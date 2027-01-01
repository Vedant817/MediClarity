/**
 * T02/F02 two-report comparison: partition two verified reports'
 * rows into repeated (same series, comparable), newly present,
 * absent from the latest, incompatible (same analyte name, different
 * series identity), and needs-review (unverified values). Matching
 * uses the shared series identity (name + unit + code/printed-test
 * qualifier) — the same rule charts use — so a fasting glucose never
 * compares against a post-meal one, and nothing here interprets a
 * value clinically: direction words are descriptive only.
 */
import { seriesKeyOf } from "./trend-series.ts";

export type CompareRow = {
  id: string;
  reportId: string;
  canonicalName: string;
  test: string;
  value: number;
  unit?: string | null;
  ucumUnit?: string | null;
  loinc?: string | null;
  localCode?: string | null;
  flag?: string | null;
  date: string;
  valueGrounded?: boolean | null;
  sourceLab?: string | null;
  refMin?: number | null;
  refMax?: number | null;
  refText?: string | null;
  referenceRangeSource?: "lab_provided" | "not_provided" | null;
};

export type ComparedPair = {
  key: string;
  name: string;
  before: CompareRow;
  after: CompareRow;
  /** Stored-axis change (same unit by construction), null when not comparable. */
  change: number | null;
  direction: "higher" | "lower" | "unchanged" | null;
  unit: string | null;
  /** T03 disclosures for this pair (laboratory / printed-range changes). */
  contextChanges: string[];
};

function rangeSignature(row: CompareRow): string {
  if (row.referenceRangeSource === "not_provided") return "none";
  return `${row.refMin ?? "?"}-${row.refMax ?? "?"}`;
}

function rangeLabel(row: CompareRow): string {
  if (row.referenceRangeSource === "not_provided") return "no printed range";
  const unit = row.ucumUnit ?? row.unit;
  return `${row.refMin ?? "?"}–${row.refMax ?? "?"}${unit ? ` ${unit}` : ""}`;
}

export type ReportComparison = {
  repeated: ComparedPair[];
  newlyPresent: CompareRow[];
  absentFromLatest: CompareRow[];
  incompatible: Array<{ name: string; before: CompareRow; after: CompareRow }>;
  /** Unverified rows; `counterpart` is the other report's row for the same series, when one exists. */
  needsReview: Array<{ row: CompareRow; counterpart: CompareRow | null }>;
};

function compareRows(a: CompareRow, b: CompareRow): number {
  if (a.date !== b.date) return a.date < b.date ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function groupBySeries(rows: CompareRow[]): Map<string, CompareRow[]> {
  const groups = new Map<string, CompareRow[]>();
  for (const row of rows) {
    const key = seriesKeyOf({
      canonicalName: row.canonicalName,
      test: row.test,
      unit: row.unit ?? null,
      ucumUnit: row.ucumUnit ?? null,
      loinc: row.loinc ?? null,
      localCode: row.localCode ?? null,
    });
    const group = groups.get(key) ?? [];
    group.push(row);
    groups.set(key, group);
  }
  for (const group of groups.values()) group.sort(compareRows);
  return groups;
}

export function compareReports(olderRows: CompareRow[], newerRows: CompareRow[]): ReportComparison {
  const older = groupBySeries(olderRows);
  const newer = groupBySeries(newerRows);
  const repeated: ComparedPair[] = [];
  const newlyPresent: CompareRow[] = [];
  const absentFromLatest: CompareRow[] = [];
  const incompatible: ReportComparison["incompatible"] = [];
  const needsReview: ReportComparison["needsReview"] = [];
  const classified = new Set<string>();
  const unpairedBefore: CompareRow[] = [];
  const unpairedAfter: CompareRow[] = [];

  const keys = new Set([...older.keys(), ...newer.keys()]);
  for (const key of keys) {
    const beforeRows = older.get(key) ?? [];
    const afterRows = newer.get(key) ?? [];
    const pairCount = Math.min(beforeRows.length, afterRows.length);
    for (let i = 0; i < pairCount; i += 1) {
      const before = beforeRows[i];
      const after = afterRows[i];
      if (before.valueGrounded === false || after.valueGrounded === false) {
        if (before.valueGrounded === false) {
          needsReview.push({ row: before, counterpart: after });
          classified.add(before.id);
        }
        if (after.valueGrounded === false) {
          needsReview.push({ row: after, counterpart: before });
          classified.add(after.id);
        }
        continue;
      }
      classified.add(before.id);
      classified.add(after.id);
      const change = after.value - before.value;
      const contextChanges: string[] = [];
      if (
        before.sourceLab?.trim() &&
        after.sourceLab?.trim() &&
        before.sourceLab.trim() !== after.sourceLab.trim()
      ) {
        contextChanges.push(
          `Laboratory changed (${before.sourceLab.trim()} → ${after.sourceLab.trim()})`,
        );
      }
      if (rangeSignature(before) !== rangeSignature(after)) {
        contextChanges.push(`Printed range changed (${rangeLabel(before)} → ${rangeLabel(after)})`);
      }
      repeated.push({
        key,
        name: before.canonicalName || before.test,
        before,
        after,
        change,
        direction: change > 0 ? "higher" : change < 0 ? "lower" : "unchanged",
        unit: after.ucumUnit ?? after.unit ?? null,
        contextChanges,
      });
    }
    // Excess rows stay unpaired for now: a same-name/different-series
    // counterpart below may claim them as incompatible instead.
    for (let i = pairCount; i < beforeRows.length; i += 1) unpairedBefore.push(beforeRows[i]);
    for (let i = pairCount; i < afterRows.length; i += 1) unpairedAfter.push(afterRows[i]);
  }

  // Same analyte name, different series identity (unit or code) among
  // the still-unpaired rows: shown as incompatible, never compared
  // numerically, and claimed here so they cannot also appear as
  // newly-present/absent. Ungrounded rows never pair — they fall to
  // needsReview in the leftover classification below.
  const keyOf = (row: CompareRow) =>
    seriesKeyOf({
      canonicalName: row.canonicalName,
      test: row.test,
      unit: row.unit ?? null,
      ucumUnit: row.ucumUnit ?? null,
      loinc: row.loinc ?? null,
      localCode: row.localCode ?? null,
    });
  const unpairedAfterByName = new Map<string, CompareRow[]>();
  for (const row of unpairedAfter) {
    const name = (row.canonicalName || row.test).trim().toLowerCase();
    const list = unpairedAfterByName.get(name) ?? [];
    list.push(row);
    unpairedAfterByName.set(name, list);
  }
  for (const before of unpairedBefore) {
    if (classified.has(before.id) || before.valueGrounded === false) continue;
    const name = (before.canonicalName || before.test).trim().toLowerCase();
    const after = (unpairedAfterByName.get(name) ?? []).find(
      (candidate) =>
        !classified.has(candidate.id) &&
        candidate.valueGrounded !== false &&
        keyOf(candidate) !== keyOf(before),
    );
    if (after) {
      incompatible.push({ name: before.canonicalName || before.test, before, after });
      classified.add(before.id);
      classified.add(after.id);
    }
  }

  // Leftover unpaired rows: ungrounded go to review, the rest are
  // genuinely only in one report.
  for (const row of unpairedBefore) {
    if (classified.has(row.id)) continue;
    classified.add(row.id);
    if (row.valueGrounded === false) needsReview.push({ row, counterpart: null });
    else absentFromLatest.push(row);
  }
  for (const row of unpairedAfter) {
    if (classified.has(row.id)) continue;
    classified.add(row.id);
    if (row.valueGrounded === false) needsReview.push({ row, counterpart: null });
    else newlyPresent.push(row);
  }

  const byNameDate = (a: CompareRow, b: CompareRow) =>
    a.canonicalName.localeCompare(b.canonicalName) || compareRows(a, b);
  repeated.sort((a, b) => a.name.localeCompare(b.name));
  newlyPresent.sort(byNameDate);
  absentFromLatest.sort(byNameDate);
  incompatible.sort((a, b) => a.name.localeCompare(b.name));
  needsReview.sort((a, b) => byNameDate(a.row, b.row));
  return { repeated, newlyPresent, absentFromLatest, incompatible, needsReview };
}
