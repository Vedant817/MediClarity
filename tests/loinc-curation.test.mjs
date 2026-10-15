// P4 — the "never invent a LOINC code" non-negotiable, in executable form.
//
// Three separate ways a code could be invented, each pinned here:
//   1. a code typed anywhere other than the curated table (source scan);
//   2. a code claimed for an analyte that is not in the table (runtime);
//   3. a code supplied by the model in extracted JSON (schema).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import {
  CURATED_LOINC,
  LOCAL_CODE_PREFIX,
  LOINC_PATTERN,
  localAnalyteCode,
  lookupCuratedLoinc,
  resolveAnalyteCoding,
} from "../src/lib/loinc.ts";
import { extractedLabSchema, normalizeLab } from "../src/lib/labs.ts";

const labSource = readFileSync("src/lib/labs.ts", "utf8");
const loincSource = readFileSync("src/lib/loinc.ts", "utf8");

test("the curated table is well-formed", () => {
  assert.ok(CURATED_LOINC.length >= 10, "table should cover the core analytes");
  const codes = new Set();
  const analytes = new Set();
  for (const entry of CURATED_LOINC) {
    assert.match(entry.loinc, LOINC_PATTERN, `${entry.analyte} has a malformed code`);
    assert.ok(!codes.has(entry.loinc), `duplicate code ${entry.loinc}`);
    assert.ok(!analytes.has(entry.analyte), `duplicate analyte ${entry.analyte}`);
    codes.add(entry.loinc);
    analytes.add(entry.analyte);
    assert.ok(entry.longCommonName.length > 3, `${entry.analyte} has no long common name`);
    assert.match(entry.source, /loinc\.org/i);
  }
});

test("no review is claimed without a named reviewer and date", () => {
  for (const entry of CURATED_LOINC) {
    if (entry.review.state === "clinician_reviewed") {
      assert.ok(entry.review.reviewer, `${entry.analyte} claims review without a reviewer`);
      assert.match(
        entry.review.reviewedOn ?? "",
        /^\d{4}-\d{2}-\d{2}$/,
        `${entry.analyte} claims review without an ISO date`,
      );
    } else {
      assert.equal(entry.review.state, "provisional_unreviewed");
      assert.ok(entry.review.note.length > 20, `${entry.analyte} needs a review note`);
    }
  }
});

test("LOINC literals exist only in the curated table", () => {
  // A code-shaped string in the parser is how a code gets invented later.
  const strays = [...labSource.matchAll(/["']\d{1,5}-\d["']/g)].map((match) => match[0]);
  assert.deepEqual(strays, [], `src/lib/labs.ts must not contain raw LOINC literals: ${strays}`);
  assert.match(loincSource, /CURATED_LOINC/);
});

test("a known analyte is coded from the table, with review state attached", () => {
  const lab = normalizeLab({ test: "Hb", value: 12.3, unit: "g/dL", refMin: 13, refMax: 17 });
  assert.equal(lab.canonicalName, "Hemoglobin");
  assert.equal(lab.loinc, "718-7");
  assert.equal(lab.loincReview, "provisional_unreviewed");
  assert.equal(lab.normalization.loincMapping, "curated_table");
  assert.equal(lab.localCode, undefined);
  assert.match(lab.codingProvenance ?? "", /loinc\.org/);
});

test("an unknown analyte gets a local code and no standard code", () => {
  const lab = normalizeLab({ test: "Serum Ferritin", value: 18, unit: "ng/mL" });
  assert.equal(lab.loinc, undefined);
  assert.equal(lab.normalization.loincMapping, "none");
  assert.match(lab.localCode ?? "", new RegExp(`^${LOCAL_CODE_PREFIX}:`));
  assert.doesNotMatch(lab.localCode ?? "", LOINC_PATTERN);
  assert.match(lab.codingProvenance ?? "", /not in the curated vocabulary/);
});

test("a known analyte with no curated code still avoids claiming one", () => {
  // Vitamin D is transcribed from documents but deliberately uncoded.
  const lab = normalizeLab({ test: "Vitamin D 25-OH", value: 18.5, unit: "ng/mL" });
  assert.equal(lab.canonicalName, "Vitamin D");
  assert.equal(lab.loinc, undefined);
  assert.equal(lab.normalization.loincMapping, "none");
  assert.match(lab.localCode ?? "", /^MC-LOCAL:/);
});

test("local codes are stable, distinct, and derive only from the name", () => {
  assert.equal(localAnalyteCode("Serum Ferritin"), localAnalyteCode("  serum ferritin "));
  assert.notEqual(localAnalyteCode("Serum Ferritin"), localAnalyteCode("Serum Folate"));
  assert.match(localAnalyteCode("Free T3"), /^MC-LOCAL:free-t3-[0-9a-f]{8}$/);
});

test("a model-supplied LOINC code never reaches the store", () => {
  const parsed = extractedLabSchema.parse({
    test: "Serum Ferritin",
    value: 18,
    unit: "ng/mL",
    loinc: "2276-4", // the model must not be able to introduce a code
    canonicalName: "Hemoglobin",
  });
  assert.equal("loinc" in parsed, false);
  assert.equal("canonicalName" in parsed, false);
  const lab = normalizeLab(parsed);
  assert.equal(lab.loinc, undefined);
  assert.match(lab.localCode ?? "", /^MC-LOCAL:/);
});

test("coding resolution cannot be talked into a code by a canonical name alone", () => {
  // Even if a caller passes a canonical name that exists in the table, an
  // unmatched alias means the document was not recognised — no code.
  const coding = resolveAnalyteCoding({
    canonicalName: "Hemoglobin",
    test: "Some Unrecognised Line",
    aliasMatched: false,
  });
  assert.equal(coding.loinc, undefined);
  assert.equal(coding.loincMapping, "none");
  assert.match(coding.localCode ?? "", /^MC-LOCAL:/);
  assert.equal(lookupCuratedLoinc("Hemoglobin")?.loinc, "718-7");
});

test("the stored lab shape accepts both a coded and an uncoded analyte", async () => {
  const mongoose = (await import("mongoose")).default;
  const LabResult = (await import("../src/models/labResult.ts")).default;
  const reportId = new mongoose.Types.ObjectId();

  const coded = normalizeLab({ test: "Hb", value: 12.3, unit: "g/dL", refMin: 13, refMax: 17 });
  const uncoded = normalizeLab({ test: "Serum Ferritin", value: 18, unit: "ng/mL" });

  const codedDoc = new LabResult({ ...coded, userId: "user_test", reportId });
  await codedDoc.validate();
  assert.equal(codedDoc.loinc, "718-7");
  assert.equal(codedDoc.loincReview, "provisional_unreviewed");
  assert.equal(codedDoc.normalization.loincMapping, "curated_table");

  const uncodedDoc = new LabResult({ ...uncoded, userId: "user_test", reportId });
  await uncodedDoc.validate();
  assert.equal(uncodedDoc.loinc, undefined);
  assert.match(uncodedDoc.localCode ?? "", /^MC-LOCAL:/);
  assert.equal(uncodedDoc.normalization.loincMapping, "none");

  // Rows written before the curated table must still be loadable.
  const legacyDoc = new LabResult({
    ...coded,
    userId: "user_test",
    reportId,
    normalization: { ...coded.normalization, loincMapping: "candidate_alias_map" },
  });
  await legacyDoc.validate();
  assert.equal(legacyDoc.normalization.loincMapping, "candidate_alias_map");
});
