// Goal 5/7 unit-conflict flagging: trend series carry distinct printed
// units and flag cross-report unit differences; same-report detector
// flags duplicate analytes printed in different units.
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildSeries } from "../src/lib/trend-series.ts";
import { detectUnitConflicts } from "../src/lib/report-signals.ts";

function lab(overrides) {
  return {
    id: Math.random().toString(36).slice(2),
    canonicalName: "Glucose",
    test: "Glucose, Fasting",
    value: 100,
    unit: "mg/dL",
    ucumUnit: "mg/dL",
    flag: "normal",
    date: "2026-01-15",
    ...overrides,
  };
}

test("buildSeries lists distinct printed units and flags within-series conflict", () => {
  const series = buildSeries([
    lab({ id: "a", date: "2026-01-01", unit: "mg/dL", original: { value: 100, unit: "mg/dL" } }),
    lab({ id: "b", date: "2026-02-01", unit: "mg/dL", original: { value: 5.6, unit: "mmol/L" } }),
  ]);
  assert.equal(series.length, 1);
  assert.deepEqual(series[0].units, ["mg/dL", "mmol/L"]);
  assert.equal(series[0].unitConflict, true);
});

test("buildSeries flags cross-series unit split for the same analyte", () => {
  const series = buildSeries([
    lab({ id: "a", date: "2026-01-01", ucumUnit: "mg/dL", unit: "mg/dL" }),
    lab({ id: "b", date: "2026-02-01", ucumUnit: "mmol/L", unit: "mmol/L", value: 5.6 }),
  ]);
  assert.equal(series.length, 2);
  assert.ok(series.every((s) => s.unitConflict));
});

test("same name + same unit but different qualifier (fasting vs post-meal) is not a unit conflict", () => {
  const series = buildSeries([
    lab({ id: "a", date: "2026-01-01", test: "Glucose, Fasting" }),
    lab({ id: "b", date: "2026-02-01", test: "Glucose, Post-meal", value: 160 }),
  ]);
  assert.equal(series.length, 2);
  assert.ok(series.every((s) => !s.unitConflict));
});

test("uniform units: no conflict flagged", () => {
  const series = buildSeries([
    lab({ id: "a", date: "2026-01-01" }),
    lab({ id: "b", date: "2026-02-01" }),
  ]);
  assert.equal(series[0].unitConflict, false);
  assert.deepEqual(series[0].units, ["mg/dL"]);
});

test("detectUnitConflicts flags same-report duplicate analytes with differing units", () => {
  const flags = detectUnitConflicts([
    { canonicalName: "Glucose", unit: "mg/dL" },
    { canonicalName: "Glucose", unit: "mmol/L" },
    { canonicalName: "TSH", unit: "uIU/mL" },
    { canonicalName: "Glucose", unit: "mg/dL" },
  ]);
  assert.deepEqual(flags, [true, true, false, true]);
  assert.deepEqual(
    detectUnitConflicts([
      { canonicalName: "TSH", unit: "uIU/mL" },
      { canonicalName: "TSH", unit: "uIU/mL" },
    ]),
    [false, false],
  );
});
