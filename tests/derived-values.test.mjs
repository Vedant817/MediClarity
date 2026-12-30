// P6 -- derived values: the arithmetic, the unit rules and the language.
import assert from "node:assert/strict";
import { test } from "node:test";

import { deriveValues } from "../src/lib/derived-values.ts";

function row(canonicalName, value, ucumUnit = "mmol/L") {
  return { canonicalName, value, ucumUnit };
}

function byId(rows) {
  return Object.fromEntries(deriveValues(rows).map((item) => [item.id, item]));
}

test("computes the four published formulas", () => {
  const values = byId([
    row("Total Cholesterol", 5.2),
    row("HDL Cholesterol", 1.2),
    row("Sodium", 140),
    row("Chloride", 102),
    row("Bicarbonate", 24),
    { canonicalName: "Calcium", value: 9.2, ucumUnit: "mg/dL" },
    { canonicalName: "Albumin", value: 4.4, ucumUnit: "g/dL" },
    { canonicalName: "HbA1c", value: 7.1, ucumUnit: "%" },
  ]);
  assert.equal(values.non_hdl.status, "ok");
  assert.equal(values.non_hdl.value, 4);
  assert.equal(values.non_hdl.unit, "mmol/L");
  assert.equal(values.anion_gap.value, 14);
  assert.equal(values.corrected_calcium.value, 8.88);
  assert.equal(values.eag.value, 157.07);
  for (const item of Object.values(values)) {
    assert.ok(item.formula, item.id);
    assert.ok(item.source.url.startsWith("https://"), item.id);
    assert.ok(item.inputs.length > 0, item.id);
  }
});

test("a missing input is reported with what is required", () => {
  const values = byId([row("Total Cholesterol", 5.2)]);
  assert.equal(values.non_hdl.status, "missing");
  assert.deepEqual(values.non_hdl.required, ["Total Cholesterol", "HDL Cholesterol"]);
  assert.match(values.non_hdl.reason, /HDL Cholesterol is not in this report/);
  assert.equal(values.anion_gap.status, "missing");
});

test("a unit the formula is not defined in is refused, not converted", () => {
  const values = byId([
    row("Total Cholesterol", 200, "mg/dL"),
    row("HDL Cholesterol", 1.2, "mmol/L"),
  ]);
  assert.equal(values.non_hdl.status, "incompatible");
  assert.match(values.non_hdl.reason, /mg\/dL/);
  assert.match(values.non_hdl.reason, /mmol\/L/);
});

test("the same analyte twice with different units or values is refused", () => {
  const mixedUnits = byId([
    row("Sodium", 140, "mmol/L"),
    row("Sodium", 320, "mg/dL"),
    row("Chloride", 102),
    row("Bicarbonate", 24),
  ]);
  assert.equal(mixedUnits.anion_gap.status, "incompatible");
  assert.match(mixedUnits.anion_gap.reason, /more than one unit/);

  const conflicting = byId([
    row("Total Cholesterol", 5.2),
    row("Total Cholesterol", 5.5),
    row("HDL Cholesterol", 1.2),
  ]);
  assert.equal(conflicting.non_hdl.status, "incompatible");
  assert.match(conflicting.non_hdl.reason, /twice with different values/);
});

test("odd rows and empty input never throw", () => {
  for (const input of [[], null, undefined, [{}], [row("Sodium", Number.NaN)]]) {
    const values = deriveValues(input);
    assert.equal(values.length, 4);
    assert.ok(values.every((item) => item.status !== "ok" || Number.isFinite(item.value)));
  }
});

test("the copy is descriptive and never diagnostic", () => {
  const banned =
    /diagnos|indicates?|suggests?|risk|disease|disorder|abnormal|normal\b|concern|healthy|danger/i;
  const rows = [
    row("Total Cholesterol", 5.2),
    row("HDL Cholesterol", 1.2),
    row("Sodium", 140),
    row("Chloride", 102),
    row("Bicarbonate", 24),
    { canonicalName: "Calcium", value: 9.2, ucumUnit: "mg/dL" },
    { canonicalName: "Albumin", value: 4.4, ucumUnit: "g/dL" },
    { canonicalName: "HbA1c", value: 7.1, ucumUnit: "%" },
  ];
  for (const item of deriveValues(rows)) {
    assert.doesNotMatch(item.label, banned);
    if (item.status === "ok") {
      assert.doesNotMatch(item.formula, banned);
    } else {
      assert.doesNotMatch(item.reason, banned);
    }
  }
});
