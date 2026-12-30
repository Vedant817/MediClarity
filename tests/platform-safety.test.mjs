import test from "node:test";
import assert from "node:assert/strict";
import { File } from "node:buffer";
import {
  appointmentDateInTimeZone,
  appointmentTimeVariants,
  clinicClock,
  isAppointmentSlotPast,
  isCanonicalAppointmentDate,
  normalizeAppointmentTime,
  upcomingAppointmentDates,
} from "../src/lib/appointment-slot.ts";
import { LOCAL_ANALYTE_SYSTEM, labToFhirObservation } from "../src/lib/fhir.ts";
import { isValidShareToken } from "../src/lib/share-token.ts";
import { applyDeterministicSafetyRules, triageInputSchema } from "../src/lib/triage.ts";
import {
  assertOwnedCloudinaryDocumentUrl,
  safeUploadFileName,
  validateReportFile,
} from "../src/lib/upload-security.ts";

test("appointment dates and legacy times normalize without accepting impossible dates", () => {
  assert.equal(isCanonicalAppointmentDate("2028-02-29"), true);
  assert.equal(isCanonicalAppointmentDate("2027-02-29"), false);
  assert.equal(isCanonicalAppointmentDate("09/05/2026"), false);
  assert.equal(normalizeAppointmentTime("12:05 AM"), "00:05");
  assert.equal(normalizeAppointmentTime("12:05 PM"), "12:05");
  assert.deepEqual(appointmentTimeVariants("18:30"), ["18:30", "6:30 PM"]);
});

test("appointment dates use the configured clinic timezone at UTC boundaries", () => {
  const instant = new Date("2026-09-16T20:30:00.000Z");
  assert.equal(appointmentDateInTimeZone(instant, "Asia/Kolkata"), "2026-09-17");
  assert.deepEqual(upcomingAppointmentDates(3, instant, "Asia/Kolkata"), [
    "2026-09-17",
    "2026-09-18",
    "2026-09-19",
  ]);
  const clock = clinicClock(instant, "Asia/Kolkata");
  assert.equal(clock.date, "2026-09-17");
  assert.equal(clock.tomorrow, "2026-09-18");
  assert.equal(clock.time, "02:00");
});

test("past clinic-local slots are not offered", () => {
  const now = new Date("2026-09-18T11:15:00.000Z"); // 16:45 IST
  assert.equal(isAppointmentSlotPast("2026-09-18", "10:00", now, "Asia/Kolkata"), true);
  assert.equal(isAppointmentSlotPast("2026-09-18", "16:00", now, "Asia/Kolkata"), true);
  assert.equal(isAppointmentSlotPast("2026-09-18", "17:00", now, "Asia/Kolkata"), false);
  assert.equal(isAppointmentSlotPast("2026-09-19", "10:00", now, "Asia/Kolkata"), false);
});

test("emergency symptom pairs override a falsely reassuring model response", () => {
  const input = triageInputSchema.parse({ symptoms: ["chest pain", "shortness of breath"] });
  const result = applyDeterministicSafetyRules(input, {
    urgency: "low",
    timeframe: "several weeks",
    specialist: "General medicine",
    redFlags: [],
    selfCare: ["Rest"],
    disclaimer: "model text",
  });

  assert.equal(result.urgency, "high");
  // The copy is now specific rather than the bare "Seek emergency care now":
  // it must name the emergency number, because a patient told only "seek
  // emergency care" does not always know which number that means.
  assert.match(result.timeframe, /^Seek emergency care now/);
  assert.match(result.timeframe, /\b112\b/);
  assert.ok(
    result.redFlags.some((flag) => /chest pain|breathing/i.test(flag)),
    "the escalated answer must name what the patient actually reported",
  );
  assert.match(result.disclaimer, /not medical advice/i);
  assert.doesNotMatch(result.selfCare.join(" "), /rest/i);
});

test("FHIR observations retain source provenance and candidate LOINC coding", () => {
  const observation = labToFhirObservation({
    test: "Hb",
    canonicalName: "Hemoglobin",
    seriesKey: "hemoglobin:g/dL",
    value: 13.2,
    unit: "g/dL",
    refMin: 12,
    refMax: 15,
    flag: "normal",
    date: new Date("2026-09-01T00:00:00.000Z"),
    loinc: "718-7",
    source: "ocr",
    sourceLab: "Example Lab",
    sourceCountry: "IN",
    referenceRangeSource: "lab_provided",
    original: { test: "Hb", value: 13.2, unit: "g/dL", refMin: 12, refMax: 15 },
    normalization: {
      version: "test",
      aliasMatched: true,
      unitConverted: false,
      loincMapping: "curated_v1",
      mappingMethod: "exact_alias",
    },
  });

  assert.equal(observation.code.coding[0].code, "718-7");
  assert.equal(observation.valueQuantity.value, 13.2);
  assert.match(observation.note[0].text, /Example Lab/);
  // T4.3: a LOINC never leaves without the mapping that produced it.
  const provenance = observation.extension[0].extension;
  assert.equal(provenance.find((part) => part.url === "version").valueString, "curated_v1");
  assert.equal(provenance.find((part) => part.url === "method").valueString, "exact_alias");
});

test("FHIR uses the local code system when no standard code is claimed", () => {
  const observation = labToFhirObservation({
    test: "Mystery test",
    canonicalName: "Mystery test",
    value: 4,
    unit: "mg/dL",
    flag: "unknown",
    date: new Date("2026-09-01T00:00:00.000Z"),
    source: "ocr",
    localCode: "MC-UNMAPPED-1234",
    referenceRangeSource: "not_provided",
    original: { test: "Mystery test", value: 4, unit: "mg/dL" },
    normalization: {
      version: "test",
      aliasMatched: false,
      unitConverted: false,
      loincMapping: "none",
      mappingMethod: "none",
    },
  });

  assert.equal(observation.extension, undefined);
  assert.equal(observation.code.coding[0].system, LOCAL_ANALYTE_SYSTEM);
  assert.equal(observation.code.coding[0].code, "MC-UNMAPPED-1234");
  // T4.3: code.text is the printed name, not a canonical guess.
  assert.equal(observation.code.text, "Mystery test");
});

test("upload validation checks both declared type and file signature", async () => {
  const validPdf = new File([new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31])], "report.pdf", {
    type: "application/pdf",
  });
  await assert.doesNotReject(validateReportFile(validPdf));

  const disguisedPdf = new File([new Uint8Array([0x47, 0x49, 0x46])], "report.pdf", {
    type: "application/pdf",
  });
  await assert.rejects(validateReportFile(disguisedPdf), /do not match/);
  assert.equal(safeUploadFileName("../Patient Report (final).pdf"), "Patient-Report--final-.pdf");
});

test("document URLs must belong to the configured Cloudinary deployment", () => {
  const previous = process.env.CLOUDINARY_CLOUD_NAME;
  process.env.CLOUDINARY_CLOUD_NAME = "mediclarity-test";
  try {
    assert.equal(
      assertOwnedCloudinaryDocumentUrl(
        "https://res.cloudinary.com/mediclarity-test/image/upload/report.pdf",
      ).hostname,
      "res.cloudinary.com",
    );
    assert.throws(
      () => assertOwnedCloudinaryDocumentUrl("https://example.com/report.pdf"),
      /MediClarity Cloudinary/,
    );
    assert.throws(
      () =>
        assertOwnedCloudinaryDocumentUrl(
          "https://res.cloudinary.com/other/image/upload/report.pdf",
        ),
      /not owned/,
    );
  } finally {
    if (previous === undefined) delete process.env.CLOUDINARY_CLOUD_NAME;
    else process.env.CLOUDINARY_CLOUD_NAME = previous;
  }
});

test("public share tokens must match the generated base64url shape", () => {
  assert.equal(isValidShareToken("a".repeat(43)), true);
  assert.equal(isValidShareToken("not-a-real-token"), false);
  assert.equal(isValidShareToken(`${"a".repeat(42)}=`), false);
  assert.equal(isValidShareToken(undefined), false);
});
