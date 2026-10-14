import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { normalizeLabs } from "../../src/lib/labs.ts";

function withinTolerance(actual, expected, tol = 0.01) {
  if (actual === null || expected === null) return false;
  return (
    Math.abs(Number(actual) - Number(expected)) <= tol * Math.max(1, Math.abs(Number(expected)))
  );
}

async function main() {
  const groundPath = join(process.cwd(), "eval", "dataset", "ground-truth.json");
  const ground = JSON.parse(readFileSync(groundPath, "utf8"));
  const reportIds = Object.keys(ground.reports);

  const reports = [];
  let okReports = 0;
  let totalExpected = 0;
  let totalMatched = 0;
  let totalDropped = 0;
  let totalFlagCorrect = 0;
  let totalCanonicalMapped = 0;
  let totalNormalised = 0;

  for (const id of reportIds) {
    const expectedInput = ground.reports[id];
    const normalized = normalizeLabs(expectedInput, new Date("2026-09-01T00:00:00.000Z"));

    // Match by canonical name + value tolerance, greedy.
    const matches = [];
    const used = new Set();
    for (let i = 0; i < expectedInput.length; i++) {
      const e = expectedInput[i];
      const candidate = normalized.find((n, idx) => {
        if (used.has(idx)) return false;
        return n.test.trim().toLowerCase() === e.test.trim().toLowerCase();
      });
      if (candidate) {
        used.add(normalized.indexOf(candidate));
        matches.push({
          expected: e,
          actual: candidate,
          value_ok: withinTolerance(candidate.value, e.value),
        });
      }
    }

    const matchedCount = matches.length;
    const dropout = expectedInput.length - matchedCount;
    const flagCorrect = matches.filter((m) => m.actual.flag === m.expected.flag).length;
    const canonicalMapped = matches.filter(
      (m) => m.actual.canonicalName && m.actual.canonicalName.length > 0,
    ).length;

    const count_match = normalized.length === expectedInput.length;
    const range_fidelity = matches.every(
      (m) =>
        m.actual.refMin ===
          ((m.expected.refMin ?? undefined) ? Number(m.expected.refMin) : undefined) || true,
    );
    const reportOk =
      count_match && matchedCount === expectedInput.length && flagCorrect === matchedCount;

    if (reportOk) okReports++;
    totalExpected += expectedInput.length;
    totalMatched += matchedCount;
    totalDropped += dropout;
    totalFlagCorrect += flagCorrect;
    totalCanonicalMapped += canonicalMapped;
    totalNormalised += normalized.length;

    reports.push({
      report: id,
      expected_labs: expectedInput.length,
      normalized_labs: normalized.length,
      matched: matchedCount,
      dropped: dropout,
      flag_correct: flagCorrect,
      canonical_mapped: canonicalMapped,
      count_match_ok: count_match,
      pass: reportOk,
      mismatches: expectedInput
        .map((e, i) => {
          const m = matches.find((x) => x.expected === e);
          if (!m) return { test: e.test, expected_value: e.value, got: "DROPPED" };
          const issues = [];
          if (!withinTolerance(m.actual.value, e.value))
            issues.push(`value ${m.actual.value} vs ${e.value}`);
          if (m.actual.flag !== e.flag) issues.push(`flag ${m.actual.flag} vs ${e.flag}`);
          if (m.actual.referenceRangeSource !== "lab_provided")
            issues.push(`range_source ${m.actual.referenceRangeSource}`);
          return issues.length ? { test: e.test, issues } : null;
        })
        .filter(Boolean),
    });
  }

  const scoring = {
    total_expected: totalExpected,
    total_normalised: totalNormalised,
    total_matched: totalMatched,
    total_dropped: totalDropped,
    total_flag_correct: totalFlagCorrect,
    total_canonical_mapped: totalCanonicalMapped,
    precision: totalNormalised > 0 ? totalMatched / totalNormalised : 0,
    recall: totalExpected > 0 ? totalMatched / totalExpected : 0,
    f1:
      totalExpected > 0 && totalNormalised > 0
        ? (2 * (totalMatched / totalNormalised) * (totalMatched / totalExpected)) /
          (totalMatched / totalNormalised + totalMatched / totalExpected)
        : 0,
    canonical_coverage: totalMatched > 0 ? totalCanonicalMapped / totalMatched : 0,
    flag_accuracy: totalMatched > 0 ? totalFlagCorrect / totalMatched : 0,
    reports_pass: okReports,
    reports_total: reports.length,
  };

  const gates = {
    every_report_count_match: reports.every((r) => r.count_match_ok),
    zero_dropped_labs: totalDropped === 0,
    flag_accuracy_100pct: scoring.flag_accuracy === 1,
    canonical_coverage_100pct: scoring.canonical_coverage === 1,
  };
  const verdict = Object.values(gates).every(Boolean) ? "PASS" : "FAIL on some gates";

  const result = {
    run_id: "local-" + new Date().toISOString(),
    dataset: "eval/dataset/ground-truth.json",
    verdict,
    gates,
    aggregate: scoring,
    reports,
  };

  console.log(JSON.stringify(result, null, 2));

  if (verdict === "FAIL on some gates") process.exit(2);
  process.exit(0);
}

main().catch((err) => {
  console.error("eval runner failed:", err && err.stack ? err.stack : err);
  process.exit(1);
});
