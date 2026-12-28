import assert from "node:assert/strict";
import { test } from "node:test";

import { DOCUMENT_KINDS, classifyDocumentKind } from "../src/lib/document-kind.ts";

test("classifyDocumentKind detects DICOM magic bytes, HL7, FHIR, and VCF headers", () => {
  const dicom = new Uint8Array(140);
  dicom[128] = 0x44; // D
  dicom[129] = 0x49; // I
  dicom[130] = 0x43; // C
  dicom[131] = 0x4d; // M
  assert.equal(classifyDocumentKind({ bytes: dicom }).kind, "dicom_study");
  assert.equal(classifyDocumentKind({ filename: "scan.dcm" }).track, "A_NON_DIAGNOSTIC");

  assert.equal(classifyDocumentKind({ text: "MSH|^~\\&|LAB|HOSP|||" }).kind, "hl7_oru");
  assert.equal(
    classifyDocumentKind({ text: '{"resourceType":"Bundle","type":"document"}' }).kind,
    "fhir_bundle",
  );
  assert.equal(classifyDocumentKind({ text: "##fileformat=VCFv4.2\n#CHROM" }).kind, "genomics");
});

test("classifyDocumentKind classifies Tier 1 text reports accurately", () => {
  assert.equal(
    classifyDocumentKind({ text: "Hospital Discharge Summary\nDate of Admission: 2026-01-01" })
      .kind,
    "discharge_summary",
  );
  assert.equal(
    classifyDocumentKind({
      text: "Culture and Sensitivity\nOrganism isolated: E. coli\nAmikacin: Sensitive",
    }).kind,
    "culture_ast",
  );
  assert.equal(
    classifyDocumentKind({ text: "Tax Invoice\nGSTIN: 27ABCDE1234F1Z5\nTotal Amount: 1200" }).kind,
    "invoice",
  );
  assert.equal(
    classifyDocumentKind({ text: "Chest X-Ray PA View\nFindings: clear.\nImpression: normal." })
      .kind,
    "radiology_report",
  );
  assert.equal(
    classifyDocumentKind({ text: "Rx\nTab. Metformin 500mg BD for 30 days" }).kind,
    "prescription",
  );
  assert.equal(
    classifyDocumentKind({ text: "12-lead ECG\nQRS duration: 88 ms\nQT/QTc: 410 ms" }).kind,
    "ecg",
  );
  assert.equal(
    classifyDocumentKind({ text: "Spirometry\nFEV1: 3.1 L\nFVC: 3.8 L" }).kind,
    "spirometry",
  );
  assert.equal(
    classifyDocumentKind({ text: "Histopathology biopsy\nMicroscopic examination: benign." }).kind,
    "pathology",
  );
  assert.equal(
    classifyDocumentKind({ text: "Immunization record\nVaccine: Tdap\nLot No.: A123" }).kind,
    "immunization",
  );
  assert.equal(
    classifyDocumentKind({ text: "CBC Report\nHemoglobin: 13.4 g/dL\nReference range: 12-16" })
      .kind,
    "lab_report",
  );
  assert.equal(classifyDocumentKind({ text: "completely unrelated note" }).kind, "unknown");
  assert.ok(DOCUMENT_KINDS.includes("invoice"));
});
