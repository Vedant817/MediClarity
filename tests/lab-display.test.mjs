// P4 T4.4 — the display policy: printed unit first, SI only on request.
import assert from "node:assert/strict";
import { test } from "node:test";

import { labDisplay, labDisplayOptions } from "../src/lib/lab-display.ts";

const converted = {
  value: 5.55,
  unit: "mmol/L",
  original: { value: 100, unit: "mg/dL", refMin: 70, refMax: 99 },
  ucumUnit: "mmol/L",
  canonicalValue: 5.55,
};

test("the printed form is the default whenever the document row is stored", () => {
  const options = labDisplayOptions(converted);
  assert.deepEqual(options.printed, { value: 100, unit: "mg/dL" });
  assert.deepEqual(options.si, { value: 5.55, unit: "mmol/L" });
  assert.equal(options.canToggle, true);
  assert.deepEqual(labDisplay(converted, "printed"), {
    value: 100,
    unit: "mg/dL",
    canToggle: true,
  });
  assert.deepEqual(labDisplay(converted, "si"), { value: 5.55, unit: "mmol/L", canToggle: true });
});

test("a row with no stored original shows the stored value and no toggle", () => {
  const legacy = { value: 5.55, unit: "mmol/L", ucumUnit: "mmol/L" };
  const options = labDisplayOptions(legacy);
  assert.deepEqual(options.printed, { value: 5.55, unit: "mmol/L" });
  assert.equal(options.canToggle, false);
  assert.deepEqual(labDisplay(legacy, "si"), { value: 5.55, unit: "mmol/L", canToggle: false });
});

test("no toggle when printed and SI agree", () => {
  const same = {
    value: 14,
    unit: "g/dL",
    original: { value: 14, unit: "g/dL" },
    ucumUnit: "g/dL",
    canonicalValue: 14,
  };
  assert.equal(labDisplayOptions(same).canToggle, false);
  // A ug/L row is the same physical unit as g/dL after conversion: the values
  // differ, so the toggle is still offered.
  const metric = {
    value: 140,
    unit: "g/L",
    original: { value: 14, unit: "g/dL" },
    ucumUnit: "g/L",
    canonicalValue: 140,
  };
  assert.equal(labDisplayOptions(metric).canToggle, true);
});

test("a corrected row displays the corrected value, not the printed original (QA1 M1)", () => {
  const correctedRow = {
    value: 32,
    unit: "U/L",
    original: { value: 31, unit: "U/L" },
    ucumUnit: "U/L",
    canonicalValue: 32,
    confidence: "corrected",
    correctionCount: 1,
  };
  const options = labDisplayOptions(correctedRow);
  assert.deepEqual(options.printed, { value: 32, unit: "U/L" });
  assert.equal(options.canToggle, false);
  // correctionCount alone (no confidence field on some projections) suffices.
  const byCount = labDisplayOptions({ ...correctedRow, confidence: undefined });
  assert.deepEqual(byCount.printed, { value: 32, unit: "U/L" });
});

test("a missing unit renders empty rather than 'undefined'", () => {
  const unitless = { value: 1.2, unit: null, original: { value: 1.2, unit: null } };
  assert.deepEqual(labDisplayOptions(unitless).printed, { value: 1.2, unit: "" });
});
