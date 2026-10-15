import { test } from "node:test";
import assert from "node:assert/strict";

import {
  criticalValueDecision,
  isCriticalThresholdSet,
  toFiniteNumber,
} from "../src/lib/critical-values.ts";
import { normalizeLab, normalizeLabs } from "../src/lib/labs.ts";

const BANNED = ["nothing to worry", "you're fine", "normal for you", "don't worry", "probably"];

function assertNeverReassures(text, label) {
  const lower = (text ?? "").toLowerCase();
  for (const phrase of BANNED) {
    assert.ok(!lower.includes(phrase), `${label} contains banned phrase "${phrase}"`);
  }
}

// --- the values the pipeline actually stores -------------------------------
// These cases exist because the classifier used to be written in units the
// store never emits. Each one was reproduced against the old code, which either
// fired on a normal result or stayed silent on a critical one.

test("glucose: the stored mmol/L value of a normal 90 mg/dL reading does not escalate", () => {
  const lab = normalizeLab({
    test: "Fasting Glucose",
    value: 90,
    unit: "mg/dL",
    refMin: 70,
    refMax: 110,
  });
  assert.equal(lab.unit, "mmol/L");
  const d = criticalValueDecision(lab.canonicalName, lab.value, lab.unit);
  assert.equal(d.critical, false);
  assert.equal(d.level, "none");
});

test("glucose: the stored mmol/L value of a critical reading escalates in the right direction", () => {
  const high = normalizeLab({ test: "Fasting Glucose", value: 630, unit: "mg/dL" });
  const highDecision = criticalValueDecision(high.canonicalName, high.value, high.unit);
  assert.equal(highDecision.level, "critical-high");
  assert.match(highDecision.directive ?? "", /112/);

  const low = normalizeLab({ test: "Fasting Glucose", value: 30, unit: "mg/dL" });
  const lowDecision = criticalValueDecision(low.canonicalName, low.value, low.unit);
  assert.equal(lowDecision.level, "critical-low");
});

test("glucose in mg/dL still escalates (the pre-normalization unit)", () => {
  assert.equal(criticalValueDecision("Glucose", 32, "mg/dL").level, "critical-low");
  assert.equal(criticalValueDecision("Glucose", 700, "mg/dL").level, "critical-high");
});

test("platelets: a normal count in 10^3/uL does not escalate", () => {
  const d = criticalValueDecision("Platelets", 250, "10^3/uL");
  assert.equal(d.critical, false);
  assert.equal(d.level, "none");
});

test("platelets: a dangerous count escalates in any of the units printouts use", () => {
  assert.equal(criticalValueDecision("Platelets", 12, "10^3/uL").level, "critical-low");
  assert.equal(criticalValueDecision("Platelets", 12000, "/uL").level, "critical-low");
  assert.equal(criticalValueDecision("Platelets", 12, "10^9/L").level, "critical-low");
  assert.equal(
    criticalValueDecision("Platelet count", 0.012, "million/microliter").level,
    "critical-low",
  );
  // 4.2 million/µL is 4200 x 10^3/µL — a large number in a small unit, and it
  // must not be read as a raw count.
  assert.equal(criticalValueDecision("Platelet count", 4.2, "million/microliter").critical, false);
});

test("platelets in the millions (10^6/uL) are converted, not compared raw", () => {
  assert.equal(criticalValueDecision("Platelets", 0.012, "10^6/uL").level, "critical-low");
  assert.equal(criticalValueDecision("Platelets", 0.25, "10^6/uL").critical, false);
});

test("haemoglobin in g/L escalates in the right direction", () => {
  // 69 g/L is 6.9 g/dL, which is critically LOW — the old code read 70 as a
  // high value because it compared the raw number against 20.
  assert.equal(criticalValueDecision("Hemoglobin", 69, "g/L").level, "critical-low");
  assert.equal(criticalValueDecision("Hemoglobin", 6.2, "g/dL").level, "critical-low");
  assert.equal(criticalValueDecision("Hemoglobin", 21, "g/dL").level, "critical-high");
  // The bound is strict: exactly 7.0 g/dL does not escalate (conservative).
  assert.equal(criticalValueDecision("Hemoglobin", 70, "g/L").critical, false);
});

test("creatinine: the stored µmol/L value of a critical reading escalates", () => {
  const lab = normalizeLab({
    test: "Creatinine",
    value: 12,
    unit: "mg/dL",
    refMin: 0.6,
    refMax: 1.2,
  });
  assert.equal(lab.unit, "µmol/L");
  const d = criticalValueDecision(lab.canonicalName, lab.value, lab.unit);
  assert.equal(d.level, "critical-high");
  assert.match(d.directive ?? "", /112/);
});

test("creatinine below the panic threshold does not escalate", () => {
  assert.equal(criticalValueDecision("Creatinine", 2.4, "mg/dL").critical, false);
  assert.equal(criticalValueDecision("Creatinine", 200, "µmol/L").critical, false);
});

test("HbA1c is not haemoglobin: no false escalation, no false advisory", () => {
  const lab = normalizeLab({ test: "HbA1c", value: 9.4, unit: "%", refMin: 4, refMax: 5.6 });
  const d = criticalValueDecision(lab.canonicalName, lab.value, lab.unit);
  assert.equal(d.level, "none", "HbA1c must not be matched by the haemoglobin rule");
});

test("platelet indices are not platelet counts", () => {
  const pdw = criticalValueDecision("Platelet Distribution Width (PDW)", 24, "fL");
  assert.equal(pdw.level, "none");
  const mpv = criticalValueDecision("Mean Platelet Volume (MPV)", 18, "fL");
  assert.equal(mpv.level, "none");
});

test("analytes that borrow a critical analyte's name are not matched", () => {
  assert.equal(criticalValueDecision("Glycated Hemoglobin", 9.1, "%").level, "none");
  assert.equal(criticalValueDecision("HbA1c (glycosylated haemoglobin)", 9.1, "%").level, "none");
  assert.equal(criticalValueDecision("Albumin/Creatinine Ratio", 300, "mg/g").level, "none");
  assert.equal(criticalValueDecision("Creatinine Clearance", 8, "mL/min").level, "none");
  // A random (non-fasting) plasma glucose is still a blood glucose.
  assert.equal(criticalValueDecision("Random Glucose", 25, "mg/dL").level, "critical-low");
});

// --- existing safety behaviour, kept ---------------------------------------

test("severe hyperkalaemia escalates; ordinary values do not", () => {
  assert.equal(criticalValueDecision("Potassium", 7.1, "mmol/L").level, "critical-high");
  assert.equal(criticalValueDecision("Potassium", 2.0, "mmol/L").level, "critical-low");
  assert.equal(criticalValueDecision("Potassium", 4.2, "mmol/L").critical, false);
  assert.equal(criticalValueDecision("Potassium", 2.0, "mEq/L").level, "critical-low");
});

test("sodium boundaries behave", () => {
  assert.equal(criticalValueDecision("Sodium", 115, "mmol/L").level, "critical-low");
  assert.equal(criticalValueDecision("Sodium", 165, "mmol/L").level, "critical-high");
  assert.equal(criticalValueDecision("Sodium", 138, "mmol/L").critical, false);
});

test("INR escalates above 5 and tolerates a missing unit", () => {
  assert.equal(criticalValueDecision("INR", 6, null).level, "critical-high");
  assert.equal(criticalValueDecision("INR", 1.1, null).critical, false);
});

test("non-finite values fail closed", () => {
  assert.equal(criticalValueDecision("Hemoglobin", NaN, "g/dL").critical, false);
  assert.equal(criticalValueDecision("Hemoglobin", Infinity, "g/dL").critical, false);
});

test("a missing value is not zero", () => {
  // Number(null) and Number("") are both 0, and 0 g/dL would read as critical.
  assert.equal(toFiniteNumber(null), null);
  assert.equal(toFiniteNumber(undefined), null);
  assert.equal(toFiniteNumber(""), null);
  assert.equal(toFiniteNumber("   "), null);
  assert.equal(toFiniteNumber(NaN), null);
  assert.equal(toFiniteNumber("not a number"), null);
  assert.equal(toFiniteNumber("6.0"), 6);
  assert.equal(toFiniteNumber(0), 0);
});

test("unknown analyte fails closed (no invented threshold)", () => {
  const d = criticalValueDecision("Novel Marker X", 999, "widgets");
  assert.equal(d.critical, false);
  assert.equal(d.level, "none");
  assert.equal(d.directive, null);
});

test("urine and 24-hour specimens are not judged against blood thresholds", () => {
  // A urine potassium of 40 mmol/L is normal for urine and must not read as a
  // blood panic value.
  assert.equal(criticalValueDecision("Urine Potassium", 40, "mmol/L").level, "none");
  assert.equal(criticalValueDecision("24 hour urine creatinine", 1500, "mg/dL").level, "none");
  assert.equal(criticalValueDecision("Urinary Sodium", 170, "mmol/L").level, "none");
});

test("a recognised analyte with an unreadable unit gets an advisory, never silence", () => {
  const d = criticalValueDecision("Potassium", 2.0, "widgets");
  assert.equal(d.critical, false, "an unreadable unit is not a critical claim");
  assert.equal(d.level, "unit-unreadable");
  assert.match(d.directive ?? "", /unit/i);
  assert.match(d.directive ?? "", /112/i);
  assertNeverReassures(d.directive, "unit-unreadable advisory");
});

test("a recognised analyte with no unit at all gets the same advisory", () => {
  const d = criticalValueDecision("Potassium", 2.0, null);
  assert.equal(d.critical, false);
  assert.equal(d.level, "unit-unreadable");
  assert.match(d.directive ?? "", /unit/i);
});

test("critical directives name 112, ask for a clinician, and never reassure", () => {
  const cases = [
    { analyte: "Hemoglobin", value: 5.2, unit: "g/dL" },
    { analyte: "Potassium", value: 7.1, unit: "mmol/L" },
    { analyte: "Sodium", value: 118, unit: "mmol/L" },
    { analyte: "Glucose", value: 32, unit: "mg/dL" },
    { analyte: "Platelets", value: 12000, unit: "/uL" },
    { analyte: "INR", value: 6, unit: null },
    { analyte: "Creatinine", value: 11, unit: "mg/dL" },
  ];
  for (const { analyte, value, unit } of cases) {
    const d = criticalValueDecision(analyte, value, unit);
    assert.equal(d.critical, true, `${analyte}: expected critical`);
    assert.match(d.directive ?? "", /112/, `${analyte}: directive must name 112`);
    assert.match(d.directive ?? "", /doctor/i, `${analyte}: directive must ask for a clinician`);
    assert.match(d.directive ?? "", /not medical advice/i, `${analyte}: disclaimer required`);
    assertNeverReassures(d.directive, `${analyte} directive`);
  }
});

test("critical threshold set coverage >= 7", () => {
  assert.equal(isCriticalThresholdSet(), true);
});

test("thresholds are deliberately conservative: no mid-range value crosses", () => {
  const ordinary = [
    ["Hemoglobin", 9.0, "g/dL"],
    ["Potassium", 3.1, "mmol/L"],
    ["Sodium", 130, "mmol/L"],
    ["Glucose", 55, "mg/dL"],
    ["Glucose", 300, "mg/dL"],
    ["Platelets", 60, "10^3/uL"],
    ["Creatinine", 2.2, "mg/dL"],
    ["INR", 3.4, null],
  ];
  for (const [analyte, value, unit] of ordinary) {
    const d = criticalValueDecision(analyte, value, unit);
    assert.equal(d.critical, false, `${analyte} ${value}: must not escalate`);
    assert.equal(d.level, "none", `${analyte} ${value}: must not even advise`);
  }
});

test("a whole normalized report classifies against the units it stores", () => {
  const labs = normalizeLabs([
    { test: "Hb", value: 6.4, unit: "g/dL", refMin: 13, refMax: 17 },
    { test: "Fasting Glucose", value: 101, unit: "mg/dL", refMin: 70, refMax: 110 },
    { test: "Creatinine", value: 12, unit: "mg/dL", refMin: 0.6, refMax: 1.2 },
    { test: "Platelets", value: 241, unit: "10^3/uL", refMin: 150, refMax: 450 },
    { test: "HbA1c", value: 9.4, unit: "%", refMin: 4, refMax: 5.6 },
  ]);
  const levels = labs.map((lab) => [
    lab.canonicalName,
    criticalValueDecision(lab.canonicalName, lab.value, lab.unit).level,
  ]);
  assert.deepEqual(levels, [
    ["Hemoglobin", "critical-low"],
    ["Glucose", "none"],
    ["Creatinine", "critical-high"],
    ["Platelets", "none"],
    ["HbA1c", "none"],
  ]);
});
