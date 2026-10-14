import { test } from "node:test";
import assert from "node:assert/strict";

import { criticalValueDecision, isCriticalThresholdSet } from "../src/lib/critical-values.ts";

test("critical: very low haemoglobin is flagged with 112", () => {
  const d = criticalValueDecision("Hemoglobin", 5.2, "g/dL");
  assert.equal(d.level, "critical-low");
  assert.equal(d.critical, true);
  assert.match(d.directive ?? "", /112/);
  assert.match(d.directive ?? "", /now/i);
});

test("critical: severe hyperkalemia is flagged", () => {
  const d = criticalValueDecision("Potassium", 7.1, "mmol/L");
  assert.equal(d.level, "critical-high");
  assert.match(d.directive ?? "", /112/i);
  assert.match(d.directive ?? "", /heartbeat/i);
});

test("critical: severe hypoglycaemia is flagged", () => {
  const d = criticalValueDecision("Glucose", 32, "mg/dL");
  assert.equal(d.level, "critical-low");
  assert.match(d.directive ?? "", /do not drive/i);
});

test("ordinary abnormal but non-critical value returns none", () => {
  const d = criticalValueDecision("Hemoglobin", 10.5, "g/dL");
  assert.equal(d.level, "none");
  assert.equal(d.critical, false);
  assert.equal(d.directive, null);
});

test("completely normal value returns none", () => {
  const d = criticalValueDecision("Hemoglobin", 13.2, "g/dL");
  assert.equal(d.critical, false);
  assert.equal(d.directive, null);
});

test("unknown analyte fails closed (no invented threshold)", () => {
  const d = criticalValueDecision("Novel Marker X", 999, "widgets");
  assert.equal(d.critical, false);
  assert.equal(d.directive, null);
});

test("unit mismatch fails closed (never guess units)", () => {
  const d = criticalValueDecision("Potassium", 2.0, "widgets");
  assert.equal(d.critical, false);
  assert.equal(d.directive, null);
});

test("unit mismatch fails closed: no unit string implies unknown", () => {
  const d = criticalValueDecision("Potassium", 2.0, null);
  assert.equal(d.critical, false);
});

test("non-finite value fails closed", () => {
  const d1 = criticalValueDecision("Hemoglobin", NaN, "g/dL");
  const d2 = criticalValueDecision("Hemoglobin", Infinity, "g/dL");
  assert.equal(d1.critical, false);
  assert.equal(d2.critical, false);
});

test("critical directive never reassures", () => {
  const phrases = ["nothing to worry", "you're fine", "normal for you", "don't worry", "probably"];
  const tests = [
    { key: "hemoglobin", v: 5.2, u: "g/dL" },
    { key: "potassium", v: 7.1, u: "mmol/L" },
    { key: "glucose", v: 32, u: "mg/dL" },
    { key: "platelets", v: 12000, u: "/uL" },
    { key: "inr", v: 6, u: "" },
    { key: "creatinine", v: 11, u: "mg/dL" },
  ];
  for (const t of tests) {
    const d = criticalValueDecision(t.key, t.v, t.u || null);
    assert.equal(d.critical, true, `${t.key}: expected critical`);
    const text = (d.directive ?? "").toLowerCase();
    for (const p of phrases) {
      assert.ok(!text.includes(p), `${t.key} directive contains banned phrase "${p}"`);
    }
    assert.match(d.directive ?? "", /112/);
  }
  // Sodium high path tested separately
  const sodium = criticalValueDecision("Sodium", 165, "mmol/L");
  assert.equal(sodium.level, "critical-high");
  assert.match(sodium.directive ?? "", /112/);
});

test("critical threshold set coverage >= 7", () => {
  assert.equal(isCriticalThresholdSet(), true);
});

test("critical thresholds are deliberately conservative (no mid-range values cross)", () => {
  const borderline = criticalValueDecision("Hemoglobin", 9.0, "g/dL");
  assert.equal(borderline.critical, false);
});
