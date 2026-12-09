import test from "node:test";
import assert from "node:assert/strict";
import { analyteTable } from "../src/lib/analyte-table.ts";
import { normalizeLab, parseJsonArray, UNIT_POLICY } from "../src/lib/labs.ts";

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

test("unit policy is keyed by canonical names the table really carries", () => {
  const canonicalNames = new Set(analyteTable.analytes.map((analyte) => analyte.canonicalName));
  for (const name of Object.keys(UNIT_POLICY)) {
    assert.ok(canonicalNames.has(name), `UNIT_POLICY key "${name}" is not a table canonical name`);
  }
  for (const [name, policy] of Object.entries(UNIT_POLICY)) {
    for (const [unit, conversion] of Object.entries(policy.conversions ?? {})) {
      assert.ok(policy.canonicalUnit, `${name} converts ${unit} but names no canonical unit`);
      assert.notEqual(unit, policy.canonicalUnit?.toLowerCase());
      assert.ok(conversion.factor > 0 && conversion.label.length > 0);
    }
  }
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
