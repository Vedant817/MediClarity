// P4 T4.4 — the display policy: printed unit first, SI only on request.
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  formatPrintedLabValue,
  labDisplay,
  labDisplayOptions,
  printedReferenceBounds,
} from "../src/lib/lab-display.ts";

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

test("formatPrintedLabValue prefers printed units and rounds long SI floats (W06)", () => {
  // Stored normalized SI float + printed original -> printed form, clean.
  assert.deepEqual(
    formatPrintedLabValue({
      value: 5.4305663,
      unit: "mmol/L",
      original: { value: 210, unit: "mg/dL" },
    }),
    { value: "210", unit: "mg/dL" },
  );
  // Legacy row without original: stored float is rounded for prose.
  assert.deepEqual(formatPrintedLabValue({ value: 5.4305663, unit: "mmol/L" }), {
    value: "5.43",
    unit: "mmol/L",
  });
  // Small precise values keep their significant figures.
  assert.deepEqual(formatPrintedLabValue({ value: 0.014, unit: "mIU/L" }), {
    value: "0.014",
    unit: "mIU/L",
  });
  // Corrected rows show the corrected current value, not the original.
  assert.deepEqual(
    formatPrintedLabValue({
      value: 13.6,
      unit: "g/dL",
      original: { value: 13.5, unit: "g/dL" },
      confidence: "corrected",
      correctionCount: 1,
    }),
    { value: "13.6", unit: "g/dL" },
  );
  // Printed precision is preserved verbatim (Codex P2): no rounding is
  // applied to source measurements or user-entered corrections.
  assert.deepEqual(
    formatPrintedLabValue({
      value: 0.0149,
      unit: "mIU/L",
      original: { value: 0.0149, unit: "mIU/L" },
    }),
    { value: "0.0149", unit: "mIU/L" },
  );
  assert.deepEqual(
    formatPrintedLabValue({
      value: 13.5678,
      unit: "g/dL",
      original: { value: 13.5, unit: "g/dL" },
      confidence: "corrected",
      correctionCount: 1,
    }),
    { value: "13.5678", unit: "g/dL" },
  );
  // Missing value renders "?" rather than "undefined".
  assert.deepEqual(formatPrintedLabValue({ value: null, unit: "mg/dL" }), {
    value: "?",
    unit: "mg/dL",
  });
});

test("corrected rows display in the entered (printed) unit, not canonical SI (wave-2)", () => {
  // Stored after correction: 96 mg/dL entered -> 5.328 mmol/L stored.
  const correctedRow = {
    value: 5.328,
    unit: "mmol/L",
    original: { value: 95, unit: "mg/dL" },
    ucumUnit: "mmol/L",
    canonicalValue: 5.328,
    confidence: "corrected",
    correctionCount: 1,
    normalization: {
      unitConverted: true,
      conversionFactor: 0.0555,
      conversion: "mg/dL to mmol/L",
    },
  };
  const options = labDisplayOptions(correctedRow);
  assert.deepEqual(options.printed, { value: 96, unit: "mg/dL" });
  assert.deepEqual(options.si, { value: 5.328, unit: "mmol/L" });
  // Bounds follow the displayed (printed) unit for corrected rows too.
  assert.deepEqual(
    printedReferenceBounds({
      ...correctedRow,
      refMin: 3.885,
      refMax: 5.4945,
    }),
    { min: 70, max: 99 },
  );
});

test("unit-changing corrections display in the ENTERED unit, not the original (Codex P1)", () => {
  // Hemoglobin printed 12.5 g/dL; correction entered 131 g/L. Stored:
  // 13.1 g/dL with factor 0.1 (g/L -> g/dL). Inverse must read 131 g/L —
  // labeling it g/dL (the original unit) would overstate tenfold.
  const rebased = labDisplayOptions({
    value: 13.1,
    unit: "g/dL",
    original: { value: 12.5, unit: "g/dL" },
    ucumUnit: "g/dL",
    canonicalValue: 13.1,
    confidence: "corrected",
    correctionCount: 1,
    normalization: {
      unitConverted: true,
      conversionFactor: 0.1,
      conversion: "g/L to g/dL",
    },
  });
  assert.deepEqual(rebased.printed, { value: 131, unit: "g/L" });
  // No conversion provenance -> no inverse (stored form is the safe display).
  const noProvenance = labDisplayOptions({
    value: 13.1,
    unit: "g/dL",
    original: { value: 12.5, unit: "g/dL" },
    confidence: "corrected",
    correctionCount: 1,
    normalization: { unitConverted: true, conversionFactor: 0.1 },
  });
  assert.deepEqual(noProvenance.printed, { value: 13.1, unit: "g/dL" });
});

test("printedReferenceBounds keeps bounds in the displayed unit (Codex P1+P2)", () => {
  // refText range, NO conversion (sodium already mmol/L): bounds kept.
  assert.deepEqual(
    printedReferenceBounds({
      refMin: 135,
      refMax: 145,
      original: { value: 140 },
      normalization: { unitConverted: false },
    }),
    { min: 135, max: 145 },
  );
  // refText range WITH conversion (cholesterol 210 mg/dL, "<200"): the
  // canonical bound (5.172 mmol/L) inverts via the stored factor to 200.
  assert.deepEqual(
    printedReferenceBounds({
      refMin: null,
      refMax: 5.172,
      original: { value: 210 },
      normalization: { unitConverted: true, conversionFactor: 0.02586 },
    }),
    { min: null, max: 200 },
  );
  // Converted but no factor on record: omit rather than mismatch units.
  assert.deepEqual(
    printedReferenceBounds({
      refMin: 3.9,
      refMax: 5.5,
      original: { value: 100 },
      normalization: { unitConverted: true },
    }),
    { min: null, max: null },
  );
  // Authoritative parsed bounds win over raw extracted numerics (Codex
  // P1): sodium refText "135-145" with extracted original bounds 130-150
  // surfaces the normalized 135-145, not the rejected extraction.
  assert.deepEqual(
    printedReferenceBounds({
      refMin: 135,
      refMax: 145,
      original: { value: 140, refMin: 130, refMax: 150 },
      normalization: { unitConverted: false },
    }),
    { min: 135, max: 145 },
  );
  // Converted glucose: authoritative canonical bounds (parsed 70-99 mg/dL
  // x 0.0555) invert back to the printed 70-99; disagreeing extracted
  // original bounds (60-120) are ignored.
  assert.deepEqual(
    printedReferenceBounds({
      refMin: 3.885,
      refMax: 5.4945,
      original: { value: 100, refMin: 60, refMax: 120 },
      normalization: { unitConverted: true, conversionFactor: 0.0555 },
    }),
    { min: 70, max: 99 },
  );
  // Corrected rows keep the stored bounds untouched.
  assert.deepEqual(
    printedReferenceBounds({
      refMin: 4,
      refMax: 13,
      original: { value: 9, refMin: 70, refMax: 99 },
      confidence: "corrected",
      normalization: { unitConverted: true, conversionFactor: 0.0555 },
    }),
    { min: 4, max: 13 },
  );
  // Inverse conversion preserves printed bound precision (Codex P2):
  // creatinine bound printed 1.234 mg/dL (x88.4 = 109.0856) survives the
  // round trip instead of collapsing to 1.23.
  assert.deepEqual(
    printedReferenceBounds({
      refMin: null,
      refMax: 109.0856,
      original: { value: 1.232 },
      normalization: { unitConverted: true, conversionFactor: 88.4 },
    }),
    { min: null, max: 1.234 },
  );
  assert.deepEqual(printedReferenceBounds({}), { min: null, max: null });
});
