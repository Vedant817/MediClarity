import { test } from "node:test";
import assert from "node:assert/strict";

import { selectCriticalLabs } from "../src/lib/critical-banner.ts";
import {
  criticalThresholdAudit,
  criticalValueDecision,
  isCriticalThresholdSet,
  toFiniteNumber,
  unownedBoundedAnalytes,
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
  // 0.25 million/µL is 250 x 10^3/µL — a large number in a small unit, and it
  // must not be read as a raw count.
  assert.equal(criticalValueDecision("Platelet count", 0.25, "million/microliter").critical, false);
  assert.equal(criticalValueDecision("Platelets", 0.045, "million/uL").critical, false);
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
  assert.equal(lab.unit, "umol/L");
  assert.equal(lab.ucumUnit, "umol/L");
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

// ---------------------------------------------------------------------------
// QA round 2 (2026-10-15): the unit table was tuned to the tests' spelling of
// units rather than the units Indian printouts actually use, and several
// glucose / electrolyte names never reached the classifier at all. Each test
// below is one of those reproductions.
// ---------------------------------------------------------------------------

test("Indian glucose printouts escalate: RBS, GRBS, PPBS, BSL, blood sugar", () => {
  for (const name of ["RBS", "GRBS", "PPBS", "BSL", "Blood Sugar Random", "Random Blood Sugar"]) {
    assert.equal(criticalValueDecision(name, 25, "mg/dL").level, "critical-low", name);
  }
  // 650 mg/dL is in the DKA/HHS range.
  assert.equal(criticalValueDecision("Blood Sugar Random", 650, "mg/dL").level, "critical-high");
  // And the normalizer folds them into the one glucose series.
  const lab = normalizeLabs([{ test: "RBS", value: 25, unit: "mg/dL" }])[0];
  assert.equal(lab.canonicalName, "Glucose");
  assert.equal(criticalValueDecision(lab.canonicalName, lab.value, lab.unit).level, "critical-low");
});

test("electrolyte symbol printouts escalate: K+, Na+, S. K+, Serum Na", () => {
  assert.equal(criticalValueDecision("K+", 7.8, "mmol/L").level, "critical-high");
  assert.equal(criticalValueDecision("S. K+", 2.1, "mmol/L").level, "critical-low");
  assert.equal(criticalValueDecision("Na+", 118, "mmol/L").level, "critical-low");
  assert.equal(criticalValueDecision("Serum Na", 168, "mmol/L").level, "critical-high");
  // A bare K is potassium; vitamin K is not.
  assert.equal(criticalValueDecision("K", 6.5, "mmol/L").level, "critical-high");
  assert.equal(criticalValueDecision("Vitamin K", 0.5, "ng/mL").level, "none");
});

test("the units Indian printouts use for haemoglobin are all understood", () => {
  for (const unit of ["g/dL", "gm/dL", "gm/dl", "g%", "gm%"]) {
    assert.equal(criticalValueDecision("Haemoglobin", 5, unit).level, "critical-low", unit);
  }
  assert.equal(criticalValueDecision("Hemoglobin", 50, "g/L").level, "critical-low");
  assert.equal(criticalValueDecision("Hemoglobin", 50, "gm/L").level, "critical-low");
});

test("platelet units beyond the ASCII spelling are understood", () => {
  for (const unit of ["10^3/uL", "10^3/µL", "10³/µL", "x10^3/µL", "K/uL", "K/µL", "thou/uL"]) {
    assert.equal(criticalValueDecision("Platelets", 10, unit).level, "critical-low", unit);
  }
  assert.equal(criticalValueDecision("Platelets", 250000, "cells/cumm").level, "none");
  // 0.15 lakh/cmm is 15 x 10^3/µL; 1.2 lakh/cmm (120) is an ordinary count.
  assert.equal(criticalValueDecision("Platelets", 0.15, "lakh/cmm").level, "critical-low");
  assert.equal(criticalValueDecision("Platelets", 1.2, "lakh/cmm").level, "none");
  assert.equal(criticalValueDecision("Platelets", 1200, "10^3/µL").level, "critical-high");
});

test("INR carries its printed unit as a ratio, and still escalates", () => {
  for (const unit of [null, "", "ratio", "Ratio", "(ratio)", "index"]) {
    assert.equal(criticalValueDecision("INR", 6.2, unit).level, "critical-high", String(unit));
  }
  assert.equal(criticalValueDecision("INR", 5, "ratio").critical, true); // table: >4
  assert.equal(criticalValueDecision("INR", 4, "ratio").critical, false);
  assert.equal(
    criticalValueDecision("International Normalised Ratio", 6.2, null).level,
    "critical-high",
  );
  // Seconds are prothrombin time, not an INR: advisory, not a critical claim.
  assert.equal(criticalValueDecision("PT/INR", 30, "sec").level, "unit-unreadable");
});

test("creatinine abbreviations and Indian units are read", () => {
  assert.equal(criticalValueDecision("Creat", 12, "mg/dL").level, "critical-high");
  assert.equal(criticalValueDecision("S. Creat", 12, "mg%").level, "critical-high");
  assert.equal(criticalValueDecision("Creatinine", 950, "micromol/L").level, "critical-high");
  assert.equal(criticalValueDecision("Creatinine", 950, "µmol/L").level, "critical-high");
});

test("specimens that parallel blood get an advisory, not silence", () => {
  const csf = criticalValueDecision("CSF Glucose", 20, "mg/dL");
  assert.equal(csf.critical, false, "a fluid value is never a blood critical claim");
  assert.equal(csf.level, "specimen-advisory");
  assert.match(csf.directive ?? "", /not blood/i);
  assert.match(csf.directive ?? "", /112/);
  assertNeverReassures(csf.directive, "specimen advisory");
  assert.equal(criticalValueDecision("C.S.F. Glucose", 20, "mg/dL").level, "specimen-advisory");
  assert.equal(
    criticalValueDecision("Pleural Fluid Glucose", 20, "mg/dL").level,
    "specimen-advisory",
  );
  // A CSF value that would be ordinary in blood says nothing at all.
  assert.equal(criticalValueDecision("CSF Glucose", 90, "mg/dL").level, "none");
  // Excreted specimens are left alone: there is no comparable scale.
  assert.equal(criticalValueDecision("Urine Glucose", 1000, "mg/dL").level, "none");
  assert.equal(criticalValueDecision("U. Glucose", 1000, "mg/dL").level, "none");
});

test("24-hour collections are excluded in every printed spelling", () => {
  const names = [
    "24 hr urine creatinine",
    "24 hrs creatinine",
    "24hrs creatinine",
    "24-hour creatinine",
    "24 hours creatinine",
    "Creatinine 24 Hours",
    "Urine Creatinine",
  ];
  for (const name of names) {
    assert.equal(criticalValueDecision(name, 1500, "mg/dL").level, "none", name);
  }
  // A plain creatinine is still creatinine.
  assert.equal(criticalValueDecision("S. Creatinine", 1500, "mg/dL").level, "critical-high");
});

test("analytes that borrow a critical analyte's name stay out", () => {
  const rows = [
    ["Immature Platelet Fraction", 10, "%"],
    ["Hb Electrophoresis", 12, "%"],
    ["Free Haemoglobin", 25, "mg/dL"],
    ["Fetal Haemoglobin", 90, "%"],
    ["Creatinine Kinase", 5000, "U/L"],
    ["Creatinine Phosphokinase", 5000, "U/L"],
    ["Glucose 6 Phosphate Dehydrogenase", 3.2, "U/g Hb"],
    ["Glycated Hemoglobin", 9.1, "%"],
    // The a1c guard is the one branch a mutation could silently remove: the
    // next two rows are what falsifies it.
    ["Hemoglobin A1c (HbA1c)", 9.4, "%"],
    ["Hemoglobin A1C", 33, "g/L"],
  ];
  for (const [name, value, unit] of rows) {
    assert.equal(criticalValueDecision(name, value, unit).level, "none", name);
  }
});

test("a value string that carries its unit yields its leading number", () => {
  assert.equal(toFiniteNumber("7.1 mmol/L"), 7.1);
  assert.equal(toFiniteNumber("12 mg/dL"), 12);
  assert.equal(toFiniteNumber("not a number"), null);
  assert.equal(toFiniteNumber(""), null);
});

test("thresholds are pinned, not just counted", () => {
  // isCriticalThresholdSet() only counts rules; these assertions pin what each
  // rule means, so a table edited to a wrong number cannot pass. Bounds marked
  // (table) come from the curated table's cited critical bounds (T4.6).
  const boundaries = [
    ["Hemoglobin", 6.9, "g/dL", "critical-low"],
    ["Hemoglobin", 7, "g/dL", "none"],
    ["Hemoglobin", 20.1, "g/dL", "critical-high"],
    ["Potassium", 2.8, "mmol/L", "critical-low"], // table: 2.9
    ["Potassium", 2.9, "mmol/L", "none"],
    ["Potassium", 6.1, "mmol/L", "critical-high"],
    ["Potassium", 6, "mmol/L", "none"],
    ["Sodium", 119.9, "mmol/L", "critical-low"],
    ["Sodium", 120, "mmol/L", "none"],
    ["Sodium", 155.1, "mmol/L", "critical-high"], // table: 155
    ["Sodium", 155, "mmol/L", "none"],
    ["Glucose", 49.9, "mg/dL", "critical-low"], // table: 50
    ["Glucose", 50, "mg/dL", "none"],
    ["Glucose", 400.1, "mg/dL", "critical-high"], // table: 400
    ["Glucose", 400, "mg/dL", "none"],
    ["Platelets", 39.9, "10^3/uL", "critical-low"], // table: 40
    ["Platelets", 40, "10^3/uL", "none"],
    ["Platelets", 1000.1, "10^3/uL", "critical-high"],
    ["INR", 4.01, null, "critical-high"], // table: 4
    ["INR", 4, null, "none"],
    ["Creatinine", 10.1, "mg/dL", "critical-high"], // fallback: no table bound
    ["Creatinine", 10, "mg/dL", "none"],
  ];
  for (const [analyte, value, unit, expected] of boundaries) {
    assert.equal(
      criticalValueDecision(analyte, value, unit).level,
      expected,
      `${analyte} ${value} ${unit}`,
    );
  }
});

test("a printed critical/panic marker escalates even without a known bound", () => {
  const known = criticalValueDecision("Potassium", 4.2, "mmol/L", { labMarkedCritical: true });
  assert.equal(known.level, "critical-marked");
  assert.equal(known.critical, true);
  assert.match(known.directive ?? "", /112/);
  assertNeverReassures(known.directive, "marked directive");

  // No curated bound, no known analyte: the marker still stands.
  const unknown = criticalValueDecision("Mystery test", 5, "mg/dL", { labMarkedCritical: true });
  assert.equal(unknown.level, "critical-marked");
  assert.equal(unknown.critical, true);

  // A specimen that suppresses blood thresholds does not suppress the lab's own marker.
  const urine = criticalValueDecision("Urine Glucose", 10, "mg/dL", { labMarkedCritical: true });
  assert.equal(urine.level, "critical-marked");

  // Nor does an unreadable unit.
  const badUnit = criticalValueDecision("Hemoglobin", 12, "furlongs", { labMarkedCritical: true });
  assert.equal(badUnit.level, "critical-marked");

  // A crossed bound keeps its more specific directive.
  assert.equal(
    criticalValueDecision("Potassium", 6.5, "mmol/L", { labMarkedCritical: true }).level,
    "critical-high",
  );

  // Absent or false markers change nothing.
  assert.equal(criticalValueDecision("Potassium", 4.2, "mmol/L").level, "none");
  assert.equal(
    criticalValueDecision("Potassium", 4.2, "mmol/L", { labMarkedCritical: false }).level,
    "none",
  );
});

test("the printed marker survives normalization and reaches the banner", () => {
  const marked = normalizeLab({
    test: "Potassium",
    value: 4.2,
    unit: "mmol/L",
    printedCritical: true,
  });
  assert.equal(marked.labMarkedCritical, true);
  const plain = normalizeLab({ test: "Potassium", value: 4.2, unit: "mmol/L" });
  assert.equal(plain.labMarkedCritical, undefined);

  const rows = selectCriticalLabs([
    {
      test: marked.test,
      canonicalName: marked.canonicalName,
      value: marked.value,
      unit: marked.unit,
      labMarkedCritical: marked.labMarkedCritical,
    },
  ]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].level, "critical-marked");
});

test("a printed name that reaches critical copy is bounded and stripped", () => {
  const decision = criticalValueDecision(
    "<script>alert(1)</script> " + "x".repeat(300),
    7,
    "mg/dL",
    { labMarkedCritical: true },
  );
  assert.equal(decision.level, "critical-marked");
  assert.ok(!decision.directive.includes("<script>"));
  assert.ok((decision.directive ?? "").length < 400);
});

test("a bound the lab printed exactly does not drift across the line", () => {
  // The normalizer round trip (mg/dL -> mmol/L -> mg/dL) returns values a few
  // ulps off the printed bound; the tolerance must absorb that and nothing more.
  assert.equal(criticalValueDecision("Glucose", 400 * (1 + 1e-9), "mg/dL").level, "none");
  assert.equal(criticalValueDecision("Glucose", 400 * (1 + 1e-4), "mg/dL").level, "critical-high");
});

test("every curated critical bound is consumed by a rule, with a matching unit", () => {
  assert.deepEqual(criticalThresholdAudit(), []);
  assert.deepEqual(unownedBoundedAnalytes(), []);
});

test("table analytes beyond the legacy seven escalate from their cited bounds", () => {
  const cases = [
    ["WBC", 1.5, "10^3/uL", "critical-low"],
    ["TLC", 35, "10^3/uL", "critical-high"],
    ["WBC", 8, "10^3/uL", "none"],
    ["Absolute Neutrophil Count", 0.4, "10^3/uL", "critical-low"],
    ["ANC", 0.5, "10^3/uL", "none"],
    ["Lactate", 4.5, "mmol/L", "critical-high"],
    ["Lactate", 3.9, "mmol/L", "none"],
    ["Calcium", 6.5, "mg/dL", "critical-low"],
    ["Calcium", 12.5, "mg/dL", "critical-high"],
    ["Calcium", 9.5, "mg/dL", "none"],
    ["Bicarbonate", 9, "mmol/L", "critical-low"],
    ["Bicarbonate", 41, "mmol/L", "critical-high"],
    ["Hematocrit", 17, "%", "critical-low"],
    ["Hematocrit", 56, "%", "critical-high"],
    ["Magnesium", 1.1, "mg/dL", "critical-low"],
    ["Magnesium", 4.8, "mg/dL", "critical-high"],
    ["Phosphorus", 1.0, "mg/dL", "critical-low"],
    ["ALT", 1001, "U/L", "critical-high"],
    ["SGPT", 1000, "U/L", "none"],
    ["AST", 1001, "U/L", "critical-high"],
    ["BUN", 101, "mg/dL", "critical-high"],
    ["BUN", 100, "mg/dL", "none"],
  ];
  for (const [analyte, value, unit, expected] of cases) {
    assert.equal(
      criticalValueDecision(analyte, value, unit).level,
      expected,
      `${analyte} ${value} ${unit}`,
    );
  }
});

test("a decision reports which curated row and bound source it used", () => {
  const fromTable = criticalValueDecision("Potassium", 6.5, "mmol/L");
  assert.equal(fromTable.localCode, "MC-K");
  assert.equal(fromTable.boundSource, "table");
  const fallback = criticalValueDecision("Creatinine", 12, "mg/dL");
  assert.equal(fallback.localCode, "MC-CREA");
  assert.equal(fallback.boundSource, "fallback");
  // An unmapped name never claims a curated row.
  assert.equal(criticalValueDecision("Mystery test", 1, "mg/dL").localCode, undefined);
});
