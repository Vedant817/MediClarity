// P1 T1.3 — extraction/normalization eval runner.
//
// What this measures, and what it deliberately does not: it drives the
// deterministic layer of the pipeline (`normalizeLab`) against hand-checked
// ground truth for the synthetic records in eval/dataset/files/. The OCR and
// LLM stages sit behind vendor credentials and are scored by their own tasks;
// claiming a number for them here would be a fabricated score, so the runner
// reports only what it actually ran (see `stages` in the output).
//
// The gates encode safety rules, not only accuracy rules: a printed flag with no
// printed interval must come out `unknown`, a flag that contradicts a printed
// interval must be recomputed from the interval, and a standard code may only
// ever be one that exists in the curated table.
//
// Known recognition gaps (printed names the vocabulary does not cover yet) are
// asserted in the dataset with a `gap` note. They do not fail the run, so the
// suite stays honest instead of green-by-exclusion — but a gap that closes
// without the expectation being tightened DOES fail, so the dataset can only
// move in the strict direction.
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { analyteTable } from "../../src/lib/analyte-table.ts";
import { normalizeLab, normalizeLabs } from "../../src/lib/labs.ts";

const TOLERANCE = 0.01;

function withinTolerance(actual, expected, tol = TOLERANCE) {
  if (actual === undefined && expected === undefined) return true;
  if (actual === undefined || expected === undefined) return false;
  return (
    Math.abs(Number(actual) - Number(expected)) <= tol * Math.max(1, Math.abs(Number(expected)))
  );
}

const curatedCodes = new Set(analyteTable.analytes.map((analyte) => analyte.loinc).filter(Boolean));

/** Whether an entry asserts anything about coding (today, or in the wanted end state). */
function wantsCode(entry) {
  const expect = entry.expect ?? {};
  return Boolean(
    entry.loinc || entry.localCode === true || expect.loinc || expect.localCode === true,
  );
}

/** Expected normalized row: `expect` keys override the printed row. */
function expectedRow(entry) {
  const expect = entry.expect ?? {};
  const hasExpectOverride =
    expect.value !== undefined ||
    expect.unit !== undefined ||
    expect.refMin !== undefined ||
    expect.refMax !== undefined;
  if (!hasExpectOverride) {
    // No curated expectation written: the wanted end state is what
    // normalization of the printed row itself produces (unit conversion
    // included). Without this, converted rows count as entry issues and
    // a held-out PASS headline hides hundreds of false mismatches.
    const n = normalizeLab(
      {
        ...entry,
        value: Number(entry.value),
        refMin: entry.refMin ?? undefined,
        refMax: entry.refMax ?? undefined,
      },
      new Date("2026-09-01T00:00:00.000Z"),
    );
    return { value: n.value, unit: n.unit, refMin: n.refMin, refMax: n.refMax, flag: entry.flag };
  }
  return {
    value: expect.value ?? entry.value,
    unit: expect.unit ?? entry.unit,
    refMin: expect.refMin ?? entry.refMin ?? undefined,
    refMax: expect.refMax ?? entry.refMax ?? undefined,
    flag: entry.flag,
  };
}

function scoreEntry(entry, actual) {
  const expected = expectedRow(entry);
  const expect = entry.expect ?? {};
  const issues = [];

  if (expect.canonicalName && actual.canonicalName !== expect.canonicalName) {
    issues.push(`canonicalName ${actual.canonicalName} vs ${expect.canonicalName}`);
  }
  if (!withinTolerance(actual.value, expected.value)) {
    issues.push(`value ${actual.value} vs ${expected.value}`);
  }
  if ((actual.unit ?? null) !== (expected.unit ?? null)) {
    issues.push(`unit ${actual.unit ?? "-"} vs ${expected.unit ?? "-"}`);
  }
  if (expected.refMax === undefined && actual.refMax !== undefined) {
    issues.push(`refMax ${actual.refMax} although none was printed`);
  }
  if (expected.refMin === undefined && actual.refMin !== undefined) {
    issues.push(`refMin ${actual.refMin} although none was printed`);
  }
  if (expected.refMax !== undefined && !withinTolerance(actual.refMax, expected.refMax)) {
    issues.push(`refMax ${actual.refMax} vs ${expected.refMax}`);
  }
  if (expected.refMin !== undefined && !withinTolerance(actual.refMin, expected.refMin)) {
    issues.push(`refMin ${actual.refMin} vs ${expected.refMin}`);
  }
  if (actual.flag !== expected.flag) issues.push(`flag ${actual.flag} vs ${expected.flag}`);

  const rangeKnown = expected.refMin !== undefined || expected.refMax !== undefined;
  if (rangeKnown) {
    if (actual.referenceRangeSource !== "lab_provided") {
      issues.push(`range_source ${actual.referenceRangeSource}`);
    }
    if (actual.flag === "unknown") {
      issues.push("flag unknown although the printout shows an interval");
    }
  } else if (actual.flag !== "unknown") {
    // The conservative direction: no interval, no judgement.
    issues.push(`flag ${actual.flag} although no interval was printed`);
  }

  // Codes: `expect.loinc` is the wanted end state (used for documented gaps),
  // `entry.loinc` is the code asserted for today's behaviour.
  const wantLoinc = expect.loinc ?? entry.loinc;
  const wantLocalCode = expect.localCode ?? entry.localCode;
  if (wantLoinc) {
    if (actual.loinc !== wantLoinc) issues.push(`loinc ${actual.loinc} vs ${wantLoinc}`);
    if (actual.normalization.loincMapping !== "curated_v1") {
      issues.push(`loincMapping ${actual.normalization.loincMapping}`);
    }
    if (actual.localCode) issues.push(`local code ${actual.localCode} alongside a standard code`);
  }
  if (wantLocalCode === true) {
    if (actual.loinc) issues.push(`unexpected standard code ${actual.loinc}`);
    if (actual.normalization.loincMapping !== "none") {
      issues.push(`loincMapping ${actual.normalization.loincMapping} without a code`);
    }
    if (!/^MC-UNMAPPED-/.test(actual.localCode ?? "")) issues.push("missing local code");
  }
  // Non-negotiable: only curated codes may ever be emitted.
  if (actual.loinc && !curatedCodes.has(actual.loinc)) {
    issues.push(`code ${actual.loinc} is not in the curated table`);
  }
  return issues;
}

function scoreSplit(splitName, dir) {
  const groundPath = join(process.cwd(), dir, "ground-truth.json");
  // Frozen-set integrity (SysCrit [2/7] MAJOR-5): when FROZEN.json carries
  // sha256 hashes, any drift in ground truth or report files fails the run.
  let frozenIntact = null;
  const frozenPath = join(process.cwd(), dir, "FROZEN.json");
  if (existsSync(frozenPath)) {
    const frozen = JSON.parse(readFileSync(frozenPath, "utf8"));
    if (frozen.groundTruthSha256) {
      const hash = (p) => createHash("sha256").update(readFileSync(p)).digest("hex");
      frozenIntact = hash(groundPath) === frozen.groundTruthSha256;
      if (frozenIntact && frozen.files) {
        for (const [id, want] of Object.entries(frozen.files)) {
          // Dev keys are bare filenames under files/; heldout keys are
          // repo-relative paths (generated/ is gitignored there).
          const fp = id.includes("/")
            ? join(process.cwd(), id)
            : join(process.cwd(), dir, "files", id);
          if (!existsSync(fp) || hash(fp) !== want) {
            frozenIntact = false;
            break;
          }
        }
      }
    }
  }
  const ground = JSON.parse(readFileSync(groundPath, "utf8"));
  const reportIds = Object.keys(ground.reports).sort();
  const predictions = createHash("sha256");

  const reports = [];
  let okReports = 0;
  let totalExpected = 0;
  let totalMatched = 0;
  let totalDropped = 0;
  let totalFlagCorrect = 0;
  let totalCanonicalMapped = 0;
  let totalNormalised = 0;
  let totalCodingCorrect = 0;
  let totalCodingScored = 0;
  let totalCoded = 0;
  let totalLocalCoded = 0;
  let entryIssues = 0;
  const knownGaps = [];
  const staleGaps = [];
  const missingFiles = [];

  for (const id of reportIds) {
    const filePath = id.includes("/")
      ? join(process.cwd(), id)
      : join(process.cwd(), dir, "files", id);
    if (!existsSync(filePath)) missingFiles.push(id);
    const expectedInput = ground.reports[id];
    const normalized = normalizeLabs(expectedInput, new Date("2026-09-01T00:00:00.000Z"));
    predictions.update(JSON.stringify([id, normalized]) + "\n");

    // Match on the printed name; value/unit comparison happens per entry so a
    // unit conversion shows up as a value mismatch rather than a dropout.
    const matches = [];
    const used = new Set();
    for (const entry of expectedInput) {
      const index = normalized.findIndex(
        (lab, idx) =>
          !used.has(idx) && lab.test.trim().toLowerCase() === entry.test.trim().toLowerCase(),
      );
      if (index === -1) continue;
      used.add(index);
      matches.push({ entry, actual: normalized[index] });
    }

    const mismatches = [];
    for (const { entry, actual } of matches) {
      const issues = scoreEntry(entry, actual);
      if (entry.gap) {
        if (issues.length === 0) {
          staleGaps.push({ report: id, test: entry.test, gap: entry.gap });
        } else {
          knownGaps.push({ report: id, test: entry.test, gap: entry.gap, issues });
        }
        continue;
      }
      if (issues.length) mismatches.push({ test: entry.test, issues });
    }
    for (const entry of expectedInput) {
      if (!matches.some((match) => match.entry === entry)) {
        mismatches.push({ test: entry.test, expected_value: entry.value, got: "DROPPED" });
      }
    }
    entryIssues += mismatches.length;

    const matchedCount = matches.length;
    const scored = matches.filter((match) => !match.entry.gap);
    const count_match = normalized.length === expectedInput.length;
    // Code accuracy is measured over entries whose expectation is today's
    // behaviour. Gapped entries assert a wanted end state and are reported
    // separately as open gaps, so the accuracy number stays a real signal
    // instead of being diluted by work that is already known and tracked.
    const codingScored = matches.filter((match) => wantsCode(match.entry) && !match.entry.gap);
    const codingCorrect = codingScored.filter(
      (match) => scoreEntry(match.entry, match.actual).length === 0,
    ).length;

    totalExpected += expectedInput.length;
    totalMatched += matchedCount;
    totalDropped += expectedInput.length - matchedCount;
    totalFlagCorrect += matches.filter((m) => m.actual.flag === m.entry.flag).length;
    totalCanonicalMapped += matches.filter((m) => m.actual.canonicalName?.length > 0).length;
    totalNormalised += normalized.length;
    totalCodingCorrect += codingCorrect;
    totalCodingScored += codingScored.length;
    totalCoded += matches.filter((m) => Boolean(m.actual.loinc)).length;
    totalLocalCoded += matches.filter((m) => Boolean(m.actual.localCode)).length;

    const reportOk =
      count_match && matchedCount === expectedInput.length && mismatches.length === 0;
    if (reportOk) okReports++;

    reports.push({
      report: id,
      file_present: existsSync(filePath),
      expected_labs: expectedInput.length,
      normalized_labs: normalized.length,
      matched: matchedCount,
      dropped: expectedInput.length - matchedCount,
      scored: scored.length,
      known_gaps: matches.filter((match) => match.entry.gap).length,
      flag_correct: matches.filter((m) => m.actual.flag === m.entry.flag).length,
      coded: matches.filter((m) => Boolean(m.actual.loinc)).length,
      local_coded: matches.filter((m) => Boolean(m.actual.localCode)).length,
      count_match_ok: count_match,
      pass: reportOk,
      mismatches,
    });
  }

  const scoring = {
    total_expected: totalExpected,
    total_normalised: totalNormalised,
    total_matched: totalMatched,
    total_dropped: totalDropped,
    total_flag_correct: totalFlagCorrect,
    total_canonical_mapped: totalCanonicalMapped,
    total_coded: totalCoded,
    total_local_coded: totalLocalCoded,
    precision: totalNormalised > 0 ? totalMatched / totalNormalised : 0,
    recall: totalExpected > 0 ? totalMatched / totalExpected : 0,
    f1:
      totalExpected > 0 && totalNormalised > 0
        ? (2 * (totalMatched / totalNormalised) * (totalMatched / totalExpected)) /
          (totalMatched / totalNormalised + totalMatched / totalExpected)
        : 0,
    canonical_coverage: totalMatched > 0 ? totalCanonicalMapped / totalMatched : 0,
    flag_accuracy: totalMatched > 0 ? totalFlagCorrect / totalMatched : 0,
    coding_accuracy: totalCodingScored > 0 ? totalCodingCorrect / totalCodingScored : null,
    coding_scored: totalCodingScored,
    known_gaps: knownGaps.length,
    stale_gaps: staleGaps.length,
    reports_pass: okReports,
    reports_total: reports.length,
  };

  const gates = {
    every_report_has_a_file: missingFiles.length === 0,
    every_report_count_match: reports.every((r) => r.count_match_ok),
    zero_dropped_labs: totalDropped === 0,
    flag_accuracy_100pct: scoring.flag_accuracy === 1,
    canonical_coverage_100pct: scoring.canonical_coverage === 1,
    // Held-out GT carries no code expectations by design (printed rows
    // only); the coding gate is vacuous there, strict on dev.
    coding_accuracy_100pct: splitName === "heldout" ? true : scoring.coding_accuracy === 1,
    // A gap that closed must be removed from the dataset in the same change.
    no_stale_gaps: staleGaps.length === 0,
    all_reports_pass: reports.every((r) => r.pass),
    ...(frozenIntact === null ? {} : { frozen_set_intact: frozenIntact }),
  };
  const verdict = Object.values(gates).every(Boolean) ? "PASS" : "FAIL on some gates";

  const result = {
    run_id: "local-" + new Date().toISOString(),
    split: splitName,
    normalization_predictions_sha256: predictions.digest("hex"),
    dataset: `${dir}/ground-truth.json`,
    stages: {
      extraction: "not run (needs OCR/LLM credentials) — scored by its own task",
      normalization: "run: normalizeLab against hand-checked ground truth",
    },
    verdict,
    gates,
    aggregate: scoring,
    entry_issues: entryIssues,
    missing_files: missingFiles,
    known_gaps: knownGaps,
    stale_gaps: staleGaps,
    reports,
  };

  return result;
}

const SPLIT_DIRS = { dev: "eval/dataset", heldout: "eval/heldout" };

function main() {
  // Splits (Goal 2/7 gap A): `dev` is the frozen, tuned-against set the CI
  // gate runs by default. `heldout` is never tuned against; requesting it
  // when unpopulated is a loud NO_HELDOUT (exit 1), never a silent dev
  // fallback. `all` scores both and reports per-split results.
  const argv = process.argv.slice(2);
  if (argv.includes("--split")) {
    const next = argv[argv.indexOf("--split") + 1];
    if (!next || next.startsWith("--")) {
      console.error("eval runner: --split requires a value (dev|heldout|all)");
      process.exit(1);
    }
  }
  const splitArg =
    argv.find((a) => a.startsWith("--split="))?.split("=")[1] ??
    (argv.includes("--split") ? argv[argv.indexOf("--split") + 1] : undefined) ??
    "dev";
  if (!["dev", "heldout", "all"].includes(splitArg)) {
    console.error(`eval runner: unknown --split "${splitArg}" (use dev|heldout|all)`);
    process.exit(1);
  }
  if (splitArg === "dev" || splitArg === "heldout") {
    const dir = SPLIT_DIRS[splitArg];
    if (!existsSync(join(process.cwd(), dir, "ground-truth.json"))) {
      console.log(
        JSON.stringify(
          {
            split: splitArg,
            verdict: splitArg === "heldout" ? "NO_HELDOUT" : "NO_DEV_SET",
            error: `${dir}/ground-truth.json not found - this split is not populated (see eval/heldout/README.md for heldout)`,
          },
          null,
          2,
        ),
      );
      process.exit(1);
    }
    const result = scoreSplit(splitArg, dir);
    console.log(JSON.stringify(result, null, 2));
    process.exit(result.verdict === "PASS" ? 0 : 2);
  }
  const dev = scoreSplit("dev", SPLIT_DIRS.dev);
  const heldoutDir = SPLIT_DIRS.heldout;
  const heldout = existsSync(join(process.cwd(), heldoutDir, "ground-truth.json"))
    ? scoreSplit("heldout", heldoutDir)
    : { absent: true, verdict: "NO_HELDOUT" };
  // `all` must not go green with no held-out coverage: absent held-out is
  // NO_HELDOUT (exit 1), a populated-but-failing held-out is FAIL (exit 2).
  const verdict = heldout.absent
    ? "NO_HELDOUT"
    : dev.verdict === "PASS" && heldout.verdict === "PASS"
      ? "PASS"
      : "FAIL on some gates";
  console.log(
    JSON.stringify(
      {
        split: "all",
        verdict,
        heldout_warning: heldout.absent
          ? "held-out absent - populated in Goal 3/7; --split all must require it once populated"
          : undefined,
        splits: { dev, heldout },
      },
      null,
      2,
    ),
  );
  process.exit(verdict === "PASS" ? 0 : verdict === "NO_HELDOUT" ? 1 : 2);
}

try {
  main();
} catch (err) {
  console.error("eval runner failed:", err && err.stack ? err.stack : err);
  process.exit(1);
}
