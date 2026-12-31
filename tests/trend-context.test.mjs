// T03 (reliability plan §5.2): context disclosures — laboratory and
// printed-range changes surface per series and per compared pair;
// unverified values never produce a computed delta.
import test from "node:test";
import assert from "node:assert/strict";
import { buildSeries, deltaFor, seriesContextNotes } from "../src/lib/trend-series.ts";
import { compareReports } from "../src/lib/report-compare.ts";

let nextId = 0;
function lab(overrides = {}) {
  nextId += 1;
  const value = overrides.value ?? 7.1;
  const unit = overrides.unit ?? "%";
  return {
    id: `lab-${nextId}`,
    canonicalName: "HbA1c",
    test: "HbA1c",
    value,
    unit,
    ucumUnit: unit,
    refMin: 4,
    refMax: 5.6,
    original: { value, unit, refMin: 4, refMax: 5.6 },
    flag: "high",
    date: "2026-01-01T00:00:00.000Z",
    sourceLab: "City Diagnostics",
    referenceRangeSource: "lab_provided",
    ...overrides,
  };
}

test("seriesContextNotes flags laboratory and range changes, silent when stable", () => {
  const stable = buildSeries([
    lab({ date: "2026-01-01T00:00:00.000Z" }),
    lab({ date: "2026-02-01T00:00:00.000Z" }),
  ])[0];
  assert.deepEqual(seriesContextNotes(stable), []);

  const moved = buildSeries([
    lab({ date: "2026-01-01T00:00:00.000Z" }),
    lab({
      date: "2026-02-01T00:00:00.000Z",
      sourceLab: "Metropolis Labs",
      refMin: 4.2,
      refMax: 5.9,
    }),
  ])[0];
  const notes = seriesContextNotes(moved);
  assert.ok(
    notes.some((n) => n.includes("Laboratory changed")),
    notes.join(" | "),
  );
  assert.ok(
    notes.some((n) => n.includes("printed reference range changed")),
    notes.join(" | "),
  );
});

test("deltaFor refuses to compute across an unverified value", () => {
  const series = buildSeries([
    lab({ date: "2026-01-01T00:00:00.000Z" }),
    lab({ date: "2026-02-01T00:00:00.000Z", valueGrounded: false }),
  ])[0];
  assert.equal(deltaFor(series), null);
});

test("deltaFor headline discloses a laboratory change", () => {
  const series = buildSeries([
    lab({ date: "2026-01-01T00:00:00.000Z" }),
    lab({ date: "2026-02-01T00:00:00.000Z", value: 7.4, sourceLab: "Metropolis Labs" }),
  ])[0];
  const delta = deltaFor(series);
  assert.match(delta.headline, /Laboratory changed/);
});

const compareRow = (overrides = {}) => ({
  id: `row-${++nextId}`,
  reportId: "r1",
  canonicalName: "Hemoglobin",
  test: "Hemoglobin",
  value: 13,
  unit: "g/dL",
  ucumUnit: "g/dL",
  flag: "normal",
  date: "2026-11-01T00:00:00.000Z",
  sourceLab: "City Diagnostics",
  refMin: 12,
  refMax: 15,
  referenceRangeSource: "lab_provided",
  ...overrides,
});

test("compareReports annotates laboratory and range changes on the pair", () => {
  const before = compareRow({ value: 12 });
  const after = compareRow({
    reportId: "r2",
    value: 13,
    date: "2026-12-01T00:00:00.000Z",
    sourceLab: "Metropolis Labs",
    refMin: 13,
    refMax: 17,
  });
  const result = compareReports([before], [after]);
  assert.equal(result.repeated.length, 1);
  assert.equal(result.repeated[0].contextChanges.length, 2);
  assert.ok(result.repeated[0].contextChanges.some((c) => c.includes("Laboratory changed")));
  assert.ok(result.repeated[0].contextChanges.some((c) => c.includes("Printed range changed")));

  const clean = compareReports(
    [compareRow({ value: 12 })],
    [compareRow({ reportId: "r2", value: 13, date: "2026-12-01T00:00:00.000Z" })],
  );
  assert.deepEqual(clean.repeated[0].contextChanges, []);
});
