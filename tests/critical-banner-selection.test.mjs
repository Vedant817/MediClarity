// P4 — behavioural half of the critical-value banner: which rows escalate.
//
// The component is JSX and cannot run here, so its selection logic lives in
// src/lib/critical-banner.ts and is tested directly. These assertions are about
// patient-visible behaviour: a critical row must escalate, an ordinary row must
// not, and anything unreadable must not be silently dropped.
import assert from "node:assert/strict";
import { test } from "node:test";

import { selectCriticalLabs } from "../src/lib/critical-banner.ts";
import { criticalValueDecision } from "../src/lib/critical-values.ts";

function escalationFor(labs) {
  return selectCriticalLabs(labs).map((entry) => entry.directive);
}

test("an ordinary result produces no escalation", () => {
  assert.deepEqual(escalationFor([{ test: "Hb", value: 14.2, unit: "g/dL" }]), []);
});

test("a critical analyte escalates with the conservative directive", () => {
  const directives = escalationFor([
    { _id: "lab_1", test: "Hb", canonicalName: "Hemoglobin", value: 6.1, unit: "g/dL" },
  ]);
  assert.equal(directives.length, 1);
  assert.match(directives[0], /112|emergency|doctor/i);
});

test("a noisy printed name still escalates: the matcher is deliberately tolerant", () => {
  // Fail-safe direction: "Hb (sample)" contains a recognised analyte, so the
  // row escalates rather than slipping through because the name was not
  // canonical. Missing an escalation is the dangerous error, not the reverse.
  const noisy = escalationFor([{ test: "Hb (sample)", value: 5.4, unit: "g/dL" }]);
  const canonical = escalationFor([
    { test: "Hb (sample)", canonicalName: "Hemoglobin", value: 5.4, unit: "g/dL" },
  ]);
  assert.equal(noisy.length, 1);
  assert.equal(canonical.length, 1);
  assert.equal(noisy[0], canonical[0]);
});

test("a row with no usable number is skipped, not guessed at", () => {
  assert.deepEqual(
    escalationFor([
      { test: "Hemoglobin", value: null, unit: "g/dL" },
      { test: "Hemoglobin", value: "not a number", unit: "g/dL" },
      { test: "Hemoglobin" },
    ]),
    [],
  );
});

test("a bare-number string is still read as a number", () => {
  // Stored values arrive as strings through some serialisation paths.
  const directives = escalationFor([
    { test: "Hemoglobin", canonicalName: "Hemoglobin", value: "6.0", unit: "g/dL" },
  ]);
  assert.equal(directives.length, 1);
});

test("every escalating row carries a directive, so none renders blank", () => {
  const rows = selectCriticalLabs([
    { test: "Potassium", value: 7.1, unit: "mmol/L" },
    { test: "Glucose", canonicalName: "Glucose", value: 22, unit: "mmol/L" },
    { test: "Hb", value: 14, unit: "g/dL" },
  ]);
  assert.ok(rows.length >= 1);
  for (const row of rows) assert.ok(row.directive.length > 20);
});

test("an unknown analyte does not escalate on its own (no invented thresholds)", () => {
  assert.deepEqual(escalationFor([{ test: "Serum Ferritin", value: 900, unit: "ng/mL" }]), []);
});

test("missing input is handled", () => {
  assert.deepEqual(selectCriticalLabs(null), []);
  assert.deepEqual(selectCriticalLabs(undefined), []);
  assert.deepEqual(selectCriticalLabs([]), []);
});

test("selection agrees with the classifier on every row", () => {
  // This is what stops the banner from growing a threshold of its own: for a
  // spread of values around the real limits, the banner must show exactly the
  // rows the classifier escalates.
  const rows = [
    { test: "Hemoglobin", canonicalName: "Hemoglobin", value: 6.9, unit: "g/dL" },
    { test: "Hemoglobin", canonicalName: "Hemoglobin", value: 7.1, unit: "g/dL" },
    { test: "Potassium", canonicalName: "Potassium", value: 6.6, unit: "mmol/L" },
    { test: "Potassium", canonicalName: "Potassium", value: 6.4, unit: "mmol/L" },
    { test: "Platelets", canonicalName: "Platelets", value: 19, unit: "10^3/uL" },
    { test: "Platelets", canonicalName: "Platelets", value: 21, unit: "10^3/uL" },
    { test: "INR", canonicalName: "INR", value: 5.1, unit: null },
    { test: "INR", canonicalName: "INR", value: 4.9, unit: null },
    { test: "Glucose", canonicalName: "Glucose", value: 34.9, unit: "mmol/L" },
    { test: "Glucose", canonicalName: "Glucose", value: 5.6, unit: "mmol/L" },
    { test: "Creatinine", canonicalName: "Creatinine", value: 12, unit: "mg/dL" },
    { test: "Creatinine", canonicalName: "Creatinine", value: 1.1, unit: "mg/dL" },
  ];
  for (const lab of rows) {
    const decision = criticalValueDecision(lab.canonicalName, lab.value, lab.unit ?? null);
    const selected = selectCriticalLabs([lab]);
    assert.equal(
      selected.length,
      decision.level === "none" ? 0 : 1,
      `${lab.test} ${lab.value}: banner and classifier disagree`,
    );
    if (selected.length === 1) assert.equal(selected[0].directive, decision.directive);
  }
});

test("identical rows are not stacked twice", () => {
  // A re-imported report must not render the same emergency twice: repetition
  // is how a patient learns to scroll past an alert.
  const row = { test: "Hemoglobin", canonicalName: "Hemoglobin", value: 6.1, unit: "g/dL" };
  assert.equal(selectCriticalLabs([row, { ...row }]).length, 1);
  // Two genuinely different critical rows both stay.
  assert.equal(selectCriticalLabs([row, { ...row, value: 5.9 }]).length, 2);
});

test("a value string that carries its unit reaches the advisory, not silence", () => {
  const rows = selectCriticalLabs([
    { test: "Potassium", canonicalName: "Potassium", value: "7.1 mmol/L", unit: null },
  ]);
  assert.equal(rows.length, 1, "an escalation-tracked row must never be silently dropped");
  assert.equal(rows[0].level, "unit-unreadable");
  assert.match(rows[0].directive, /112/);
});

test("a fluid-specimen value outside the blood range is advised, not dropped", () => {
  const rows = selectCriticalLabs([
    { test: "CSF Glucose", canonicalName: "CSF Glucose", value: 20, unit: "mg/dL" },
  ]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].level, "specimen-advisory");
  assert.match(rows[0].directive, /112/);
  // An excreted specimen stays out entirely.
  assert.deepEqual(
    selectCriticalLabs([{ test: "Urine Potassium", value: 40, unit: "mmol/L" }]),
    [],
  );
});
