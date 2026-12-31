// F12 audit (Stage 5): patient corrections must never read as
// lab-issued amendments in FHIR output; ungrounded values disclose.
import test from "node:test";
import assert from "node:assert/strict";
import { labToFhirObservation, PATIENT_CORRECTION_EXTENSION } from "../src/lib/fhir.ts";
import { buildFhirBundle } from "../src/lib/interop/fhir-bundle.ts";
import { normalizeLab } from "../src/lib/labs.ts";

function correctedLab() {
  return {
    ...normalizeLab({
      test: "HbA1c",
      value: 7.9,
      unit: "%",
      refMin: 4.0,
      refMax: 5.6,
      reportDate: "2026-10-01T09:00:00.000Z",
      sourceLab: "Metro Diagnostics",
    }),
    confidence: "corrected",
    original: { test: "HbA1c", value: 7.4, unit: "%" },
  };
}

test("patient-corrected values are marked, never presented as lab amendments", () => {
  const obs = labToFhirObservation(correctedLab());
  assert.equal(obs.status, "final", "performer lifecycle status is not borrowed for patient edits");
  const extension = obs.extension ?? [];
  const marker = extension.find((e) => e.url === PATIENT_CORRECTION_EXTENSION);
  assert.ok(marker, "patient-correction extension present");
  assert.equal(marker.valueBoolean, true);
  const note = obs.note[0].text;
  assert.match(note, /corrected by the patient after receipt; it is not a lab-issued amendment/);
  assert.match(note, /Printed original: 7\.4 %/);
});

test("uncorrected values carry no patient-correction mark", () => {
  const lab = normalizeLab({
    test: "HbA1c",
    value: 7.4,
    unit: "%",
    refMin: 4.0,
    refMax: 5.6,
    reportDate: "2026-10-01T09:00:00.000Z",
  });
  const obs = labToFhirObservation(lab);
  assert.ok(!(obs.extension ?? []).some((e) => e.url === PATIENT_CORRECTION_EXTENSION));
  assert.ok(!obs.note[0].text.includes("corrected by the patient"));
});

test("ungrounded values disclose the grounding gap in the note", () => {
  const lab = {
    ...normalizeLab({
      test: "Glucose",
      value: 92,
      unit: "mg/dL",
      refMin: 70,
      refMax: 99,
      reportDate: "2026-10-01T09:00:00.000Z",
    }),
    valueGrounded: false,
  };
  const obs = labToFhirObservation(lab);
  assert.match(obs.note[0].text, /could not be matched confidently to its printed line/);
});

test("bundle path inherits the patient-correction marking", () => {
  const bundle = buildFhirBundle({
    type: "collection",
    labs: [correctedLab()],
    omitPatientResource: true,
    patientRef: "mc_test",
  });
  const observations = bundle.entry
    .map((e) => e.resource)
    .filter((r) => r.resourceType === "Observation");
  assert.equal(observations.length, 1);
  assert.ok(
    (observations[0].extension ?? []).some((e) => e.url === PATIENT_CORRECTION_EXTENSION),
    "bundle observations carry the correction extension via the shared mapper",
  );
});
