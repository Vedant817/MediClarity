import test from "node:test";
import assert from "node:assert/strict";
import { normalizeLab, parseJsonArray } from "../src/lib/labs.ts";

test("normalizes an alias and analyte-specific glucose units while retaining provenance", () => {
  const lab = normalizeLab({
    test: "FBS",
    value: 180,
    unit: "mg/dL",
    refMin: 70,
    refMax: 99,
    sourceLab: "Example Lab",
    sourceCountry: "IN",
    reportDate: "2026-08-20",
  });

  assert.equal(lab.canonicalName, "Glucose");
  assert.equal(lab.unit, "mmol/L");
  assert.ok(Math.abs(lab.value - 9.9899) < 0.001);
  assert.equal(lab.flag, "high");
  assert.equal(lab.original.value, 180);
  assert.equal(lab.original.unit, "mg/dL");
  assert.equal(lab.referenceRangeSource, "lab_provided");
  assert.equal(lab.sourceLab, "Example Lab");
  assert.equal(lab.normalization.unitConverted, true);
  assert.equal(lab.normalization.version, "2026-10-15");
  assert.equal(lab.normalization.aliasMatched, true);
  assert.equal(lab.normalization.loincMapping, "curated_v1");
  assert.equal(lab.normalization.mappingMethod, "exact_alias");
  assert.equal(lab.loinc, "1558-6", "FBS is the fasting row, not the random one");
  assert.equal(lab.localCode, undefined);
});

test("does not invent normal status, ranges, aliases, or conversions", () => {
  const lab = normalizeLab({ test: "Novel Marker X", value: 4.2, unit: "widgets" });

  assert.equal(lab.canonicalName, "Novel Marker X");
  assert.equal(lab.flag, "unknown");
  assert.equal(lab.refMin, undefined);
  assert.equal(lab.loinc, undefined);
  assert.equal(lab.loincReview, undefined);
  assert.equal(lab.normalization.unitConverted, false);
  assert.equal(lab.normalization.aliasMatched, false);
  assert.equal(lab.normalization.loincMapping, "none");
  assert.equal(lab.normalization.mappingMethod, "none");
  assert.match(lab.localCode ?? "", /^MC-UNMAPPED-[0-9a-f]{8}$/);
  assert.equal(lab.referenceRangeSource, "not_provided");
});

test("a range parsed from the printed text counts as provided", () => {
  const lab = normalizeLab({ test: "HbA1c", value: 7.1, unit: "%", refText: "4.0 - 5.6" });
  assert.equal(lab.refMin, 4);
  assert.equal(lab.refMax, 5.6);
  assert.equal(lab.referenceRangeSource, "lab_provided");
});

test("a curated conversion stores the canonical unit, its UCUM form and the trending value", () => {
  const lab = normalizeLab({ test: "FBS", value: 180, unit: "mg/dL" });
  assert.equal(lab.unit, "mmol/L");
  assert.equal(lab.ucumUnit, "mmol/L");
  assert.equal(lab.canonicalValue, lab.value);

  // A unit with no curated conversion is stored as printed and is not claimed
  // to be trending-comparable.
  const plain = normalizeLab({ test: "Mystery Marker", value: 4, unit: "widgets" });
  assert.equal(plain.unit, "widgets");
  assert.equal(plain.ucumUnit, undefined);
  assert.equal(plain.canonicalValue, undefined);
});

test("a printed range text is parsed and converted, and kept verbatim", () => {
  const lab = normalizeLab({
    test: "Fasting Glucose",
    value: 110,
    unit: "mg/dL",
    refText: "70-99 mg/dL",
  });
  assert.equal(lab.refText, "70-99 mg/dL");
  assert.ok(Math.abs(lab.refMin - 70 / 18.0182) < 1e-6);
  assert.ok(Math.abs(lab.refMax - 99 / 18.0182) < 1e-6);
  assert.equal(lab.flag, "high");
});

test("an ambiguous printed range falls back to the numeric fields, never a guess", () => {
  const lab = normalizeLab({
    test: "Hemoglobin",
    value: 14,
    unit: "g/dL",
    refText: "13-17, 12-16",
    refMin: 13,
    refMax: 17,
  });
  assert.equal(lab.refMin, 13);
  assert.equal(lab.refMax, 17);
  assert.equal(lab.refText, "13-17, 12-16");
});

test("a multi-band range resolves only from a printed age or sex", () => {
  const base = {
    test: "Potassium",
    value: 6,
    unit: "mmol/L",
    refText: "Adult: 4.0-5.6; Child: 3.5-5.0",
  };
  const adult = normalizeLab({ ...base, patientAge: 30 });
  assert.equal(adult.bandLabel, "Adult");
  assert.equal(adult.refMin, 4);
  assert.equal(adult.refMax, 5.6);
  assert.equal(adult.flag, "high");

  const unresolved = normalizeLab(base);
  assert.equal(unresolved.bandLabel, undefined);
  assert.equal(unresolved.flag, "unknown", "several bands with no patient data: no flag");
  assert.equal(unresolved.refBands?.length, 2);
});

test("the printed flag is provenance: kept, never trusted, discrepancy shown", () => {
  const lab = normalizeLab({
    test: "Hemoglobin",
    value: 14,
    unit: "g/dL",
    refMin: 13,
    refMax: 17,
    flag: "low",
  });
  assert.equal(lab.flag, "normal", "the computed flag comes from the range");
  assert.equal(lab.flagAsPrinted, "low");
  assert.equal(lab.flagDiscrepancy, true);

  const agreeing = normalizeLab({
    test: "Hemoglobin",
    value: 12,
    unit: "g/dL",
    refMin: 13,
    refMax: 17,
    flag: "low",
  });
  assert.equal(agreeing.flag, "low");
  assert.equal(agreeing.flagDiscrepancy, false);
});

test("a printed qualitative range yields no numeric flag", () => {
  const lab = normalizeLab({ test: "HIV", value: 1, refText: "Non-reactive" });
  assert.equal(lab.refText, "Non-reactive");
  assert.equal(lab.refMin, undefined);
  assert.equal(lab.refMax, undefined);
  assert.equal(lab.flag, "unknown");
});

test("rejects an ambiguous international date and uses the explicit fallback", () => {
  const fallback = new Date("2026-08-31T00:00:00.000Z");
  const lab = normalizeLab({ test: "Hb", value: 13, reportDate: "01/02/2026" }, fallback);
  assert.equal(lab.date.toISOString(), fallback.toISOString());
});

test("parses a fenced JSON array but rejects non-array output", () => {
  assert.deepEqual(parseJsonArray('```json\n[{"test":"Hb","value":13}]\n```'), [
    { test: "Hb", value: 13 },
  ]);
  assert.throws(() => parseJsonArray('{"test":"Hb"}'), /JSON array/);
});

test("printed numeric range wins over an inconsistent extracted flag", () => {
  const lab = normalizeLab({
    test: "Hemoglobin",
    value: 9,
    unit: "g/dL",
    refMin: 12,
    refMax: 15,
    flag: "normal",
  });
  assert.equal(lab.flag, "low");
});

test("never trusts an extracted flag that has no printed range", () => {
  // A source document that prints no range leaves the flag unknown.
  // Trusting the model's `flag` would let it invent a clinical judgement.
  const lab = normalizeLab({
    test: "Hemoglobin",
    value: 9,
    unit: "g/dL",
    flag: "low",
  });
  assert.equal(lab.flag, "unknown");
  assert.equal(lab.refMin, undefined);
  assert.equal(lab.refMax, undefined);
  assert.equal(lab.referenceRangeSource, "not_provided");
});
