// Pure scoring core for the extraction eval runner (extracted from
// extract-eval.mjs so the safety invariants are property-testable):
// invented reference ranges are flagged, flags without a printed interval
// must come out "unknown", and only curated standard codes may be emitted.
import { analyteTable } from "../../src/lib/analyte-table.ts";
import { normalizeLab } from "../../src/lib/labs.ts";

export const TOLERANCE = 0.01;

export function withinTolerance(actual, expected, tol = TOLERANCE) {
  if (actual === undefined && expected === undefined) return true;
  if (actual === undefined || expected === undefined) return false;
  return (
    Math.abs(Number(actual) - Number(expected)) <= tol * Math.max(1, Math.abs(Number(expected)))
  );
}

export const curatedCodes = new Set(
  analyteTable.analytes.map((analyte) => analyte.loinc).filter(Boolean),
);

/** Whether an entry asserts anything about coding (today, or in the wanted end state). */
export function wantsCode(entry) {
  const expect = entry.expect ?? {};
  return Boolean(
    entry.loinc || entry.localCode === true || expect.loinc || expect.localCode === true,
  );
}

/** Expected normalized row: `expect` keys override the printed row. */
export function expectedRow(entry) {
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

export function scoreEntry(entry, actual) {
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
