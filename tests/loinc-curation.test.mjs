// P4 T4.2 — the "never invent a LOINC code" non-negotiable, in executable form.
//
// Four separate ways a code could be invented, each pinned here:
//   1. a code typed anywhere other than the curated table (source scan);
//   2. a code claimed for a name the table does not carry (runtime);
//   3. a code supplied by the model in extracted JSON (schema);
//   4. a code presented as curated when the table no longer says so (FHIR).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import {
  mapPrintedName,
  UNMAPPED_CODE_PREFIX,
  unmappedAnalyteCode,
} from "../src/lib/analyte-mapper.ts";
import { analyteTable } from "../src/lib/analyte-table.ts";
import {
  codingForMapping,
  isCuratedCodeFor,
  LOINC_PATTERN,
  mappingProvenance,
  tableReviewState,
} from "../src/lib/loinc.ts";
import { extractedLabSchema, normalizeLab } from "../src/lib/labs.ts";

const codingSources = [
  "src/lib/labs.ts",
  "src/lib/loinc.ts",
  "src/lib/analyte-mapper.ts",
  "src/lib/fhir.ts",
].map((path) => [path, readFileSync(path, "utf8")]);

test("the curated table is well-formed and carries the coded analytes", () => {
  assert.ok(analyteTable.analytes.length >= 60, "T4.2 acceptance: at least 60 analytes map");
  const localCodes = new Set();
  for (const analyte of analyteTable.analytes) {
    assert.match(analyte.loinc, LOINC_PATTERN, `${analyte.localCode} has a malformed code`);
    assert.ok(!localCodes.has(analyte.localCode), `duplicate local code ${analyte.localCode}`);
    localCodes.add(analyte.localCode);
  }
  assert.equal(
    analyteTable.review.status,
    "double_checked",
    "the codes were double-derived against the LOINC service",
  );
  assert.notEqual(
    tableReviewState(),
    "clinically_reviewed",
    "no clinical sign-off has happened yet (HA-007); if it has, update this pin",
  );
});

test("LOINC literals exist only in the curated table", () => {
  // A code-shaped string in the runtime code is how a code gets invented later.
  for (const [path, source] of codingSources) {
    const strays = [...source.matchAll(/["']\d{1,5}-\d["']/g)].map((match) => match[0]);
    assert.deepEqual(strays, [], `${path} must not contain raw LOINC literals: ${strays}`);
  }
});

test("a known analyte is coded from the table, with the table's review state", () => {
  const lab = normalizeLab({ test: "Hb", value: 12.3, unit: "g/dL", refMin: 13, refMax: 17 });
  assert.equal(lab.canonicalName, "Hemoglobin");
  assert.equal(lab.loinc, "718-7");
  assert.equal(lab.loincReview, tableReviewState());
  assert.equal(lab.normalization.loincMapping, "curated_v1");
  assert.equal(lab.localCode, undefined);
  assert.match(lab.codingProvenance ?? "", /curated table curated_v1 row MC-HB \(LOINC 718-7\)/);
});

test("an unrecognised analyte gets a local code and no standard code", () => {
  const lab = normalizeLab({ test: "Transferrin Saturation", value: 15, unit: "%" });
  assert.equal(lab.loinc, undefined);
  assert.equal(lab.loincReview, undefined);
  assert.equal(lab.normalization.loincMapping, "none");
  assert.match(lab.localCode ?? "", /^MC-UNMAPPED-[0-9a-f]{8}$/);
  assert.doesNotMatch(lab.localCode ?? "", LOINC_PATTERN);
  assert.match(lab.codingProvenance ?? "", /no standard code claimed/);
});

test("an ambiguous name stays uncoded instead of guessing", () => {
  // The playbook names "Sugar" as the ambiguous case: it could be blood or
  // urine, so no row is claimed.
  const lab = normalizeLab({ test: "Sugar", value: 104, unit: "mg/dL" });
  assert.equal(lab.canonicalName, "Sugar");
  assert.equal(lab.loinc, undefined);
  assert.equal(lab.localCode, unmappedAnalyteCode("Sugar"));
  assert.equal(lab.normalization.aliasMatched, false);
  assert.equal(lab.normalization.unitConverted, false, "an unmapped name never converts units");
});

test("a dipstick glucose reading is a urine row and is never converted", () => {
  const urineGlucose = analyteTable.analytes.find((analyte) => analyte.localCode === "MC-UGLU");
  assert.ok(urineGlucose, "the table carries the urine glucose row");

  const dipstick = normalizeLab({ test: "Glucose", value: 4, unit: "4+" });
  assert.equal(dipstick.canonicalName, "Urine Glucose");
  assert.equal(dipstick.loinc, urineGlucose.loinc);
  assert.equal(dipstick.unit, "4+");
  assert.equal(dipstick.value, 4);
  assert.equal(dipstick.normalization.unitConverted, false);

  // The blood rows keep their more specific codes.
  assert.equal(normalizeLab({ test: "Glucose", value: 104, unit: "mg/dL" }).loinc, "2345-7");
  assert.equal(
    normalizeLab({ test: "Fasting Glucose", value: 104, unit: "mg/dL" }).loinc,
    "1558-6",
  );
});

test("local codes are stable, distinct, and derive only from the name", () => {
  assert.equal(
    unmappedAnalyteCode("Transferrin Saturation"),
    unmappedAnalyteCode("  transferrin saturation "),
  );
  assert.notEqual(
    unmappedAnalyteCode("Transferrin Saturation"),
    unmappedAnalyteCode("Fasting Insulin"),
  );
  assert.match(unmappedAnalyteCode("Fasting Insulin"), /^MC-UNMAPPED-[0-9a-f]{8}$/);
});

test("a model-supplied LOINC code never reaches the store", () => {
  const parsed = extractedLabSchema.parse({
    test: "Transferrin Saturation",
    value: 15,
    unit: "%",
    loinc: "9999-9", // the model must not be able to introduce a code
    canonicalName: "Hemoglobin",
  });
  assert.equal("loinc" in parsed, false);
  assert.equal("canonicalName" in parsed, false);
  const lab = normalizeLab(parsed);
  assert.equal(lab.loinc, undefined);
  assert.match(lab.localCode ?? "", new RegExp(`^${UNMAPPED_CODE_PREFIX}`));
});

test("a printed name is the only fact that can mint a code", () => {
  const coding = codingForMapping(mapPrintedName("Some Unrecognised Line"));
  assert.equal(coding.loinc, undefined);
  assert.equal(coding.loincMapping, "none");
  assert.match(coding.localCode ?? "", new RegExp(`^${UNMAPPED_CODE_PREFIX}`));

  // The emitted-code validator only recognises codes the table really holds.
  assert.equal(isCuratedCodeFor("Hemoglobin", "718-7"), true);
  assert.equal(isCuratedCodeFor("Hemoglobin", "9999-9"), false);
  assert.equal(isCuratedCodeFor("Some Unrecognised Line", "718-7"), false);
});

test("the stored lab shape accepts coded, uncoded, and legacy rows", async () => {
  const mongoose = (await import("mongoose")).default;
  const LabResult = (await import("../src/models/labResult.ts")).default;
  const reportId = new mongoose.Types.ObjectId();

  const coded = normalizeLab({ test: "Hb", value: 12.3, unit: "g/dL", refMin: 13, refMax: 17 });
  const uncoded = normalizeLab({ test: "Transferrin Saturation", value: 15, unit: "%" });

  const codedDoc = new LabResult({ ...coded, userId: "user_test", reportId });
  await codedDoc.validate();
  assert.equal(codedDoc.loinc, "718-7");
  assert.equal(codedDoc.loincReview, "double_checked");
  assert.equal(codedDoc.normalization.loincMapping, "curated_v1");

  const uncodedDoc = new LabResult({ ...uncoded, userId: "user_test", reportId });
  await uncodedDoc.validate();
  assert.equal(uncodedDoc.loinc, undefined);
  assert.match(uncodedDoc.localCode ?? "", /^MC-UNMAPPED-/);
  assert.equal(uncodedDoc.normalization.loincMapping, "none");

  // Rows written before T4.2 must still be loadable, both generations.
  for (const legacyValue of ["candidate_alias_map", "curated_table"]) {
    const legacyDoc = new LabResult({
      ...coded,
      userId: "user_test",
      reportId,
      normalization: { ...coded.normalization, loincMapping: legacyValue },
    });
    await legacyDoc.validate();
    assert.equal(legacyDoc.normalization.loincMapping, legacyValue);
  }
});

test("mapping provenance reports a legacy row honestly", () => {
  assert.deepEqual(mappingProvenance({ mappingMethod: "context" }), {
    version: "curated_v1",
    method: "context",
  });
  // A row written before T4.3 has a code but no stored method: say so instead
  // of guessing exact alias.
  assert.deepEqual(mappingProvenance({}), { version: "pre-table", method: "legacy" });
  assert.deepEqual(mappingProvenance(null), { version: "pre-table", method: "legacy" });
});
