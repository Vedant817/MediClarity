import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import {
  DEFAULT_EXPANSION_FLAGS,
  DOSE_CHANGE_REFUSAL,
  EXPANSION_FEATURE_NAMES,
  ExpansionFeatureDisabledError,
  NOT_PROVIDED_ON_RX,
  TranslationIntegrityError,
  buildInsuranceDocumentPacket,
  buildRadiologyExplanation,
  classifyInvoiceLineKind,
  formatWhatsAppReportNotice,
  isDosingOrPrescribingRequest,
  isWhatsAppOptOutMessage,
  maskClinicalTokens,
  restoreAndVerifyClinicalTokens,
  splitRadiologySections,
  structureCultureAstRows,
  structureDischargeSummary,
  structurePrescriptionLines,
  summarizeDescriptiveTrend,
  verifyWhatsAppSignature,
} from "../src/lib/expansion/index.ts";

test("all P10 expansion flags default to false and entrypoints fail closed", () => {
  for (const name of EXPANSION_FEATURE_NAMES) {
    assert.equal(DEFAULT_EXPANSION_FLAGS[name], false);
  }
  assert.throws(
    () =>
      formatWhatsAppReportNotice({
        optedIn: true,
        reportLabel: "CBC",
        flaggedCount: 1,
        reportLink: "https://example.com/r/1",
      }),
    ExpansionFeatureDisabledError,
  );
  assert.throws(() => maskClinicalTokens("Hb 12.1 g/dL"), ExpansionFeatureDisabledError);
  assert.throws(
    () =>
      buildRadiologyExplanation({
        impressionText: "Normal study",
        plainLanguageExplanation: "The printed impression notes no acute findings.",
      }),
    ExpansionFeatureDisabledError,
  );
  assert.throws(
    () => structurePrescriptionLines([{ printedName: "Metformin" }]),
    ExpansionFeatureDisabledError,
  );
  assert.throws(
    () =>
      summarizeDescriptiveTrend([
        { value: 12, unit: "g/dL", recordedAt: "2026-01-01" },
        { value: 13, unit: "g/dL", recordedAt: "2026-02-01" },
      ]),
    ExpansionFeatureDisabledError,
  );
  assert.throws(
    () => buildInsuranceDocumentPacket([{ sourceReportId: "r1", description: "CBC" }]),
    ExpansionFeatureDisabledError,
  );
  assert.throws(
    () => structureDischargeSummary("Discharge Summary"),
    ExpansionFeatureDisabledError,
  );
  assert.throws(
    () => structureCultureAstRows([{ organism: "E. coli", antibiotic: "Amikacin" }]),
    ExpansionFeatureDisabledError,
  );
});

test("WhatsApp handles opt-out keywords, signature verification, privacy redaction, and disclaimer", () => {
  assert.equal(isWhatsAppOptOutMessage("STOP"), true);
  assert.equal(isWhatsAppOptOutMessage("रोकें"), true);
  assert.equal(isWhatsAppOptOutMessage("Hello"), false);

  const secret = "whatsapp-hmac-test-value-over-32-bytes";
  const body = '{"entry":[]}';
  const sig = `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;
  assert.equal(
    verifyWhatsAppSignature({ rawBody: body, signatureHeader: sig, appSecret: secret }),
    true,
  );
  assert.equal(
    verifyWhatsAppSignature({ rawBody: body + "x", signatureHeader: sig, appSecret: secret }),
    false,
  );

  assert.throws(
    () =>
      formatWhatsAppReportNotice({
        enabled: true,
        optedIn: false,
        reportLabel: "CBC",
        flaggedCount: 2,
        reportLink: "https://example.com/r/1",
      }),
    /opt-in/i,
  );
  const redacted = formatWhatsAppReportNotice({
    enabled: true,
    optedIn: true,
    reportLabel: "CBC Panel",
    flaggedCount: 2,
    reportLink: "https://example.com/r/1",
  });
  assert.match(redacted, /Values are hidden/);
  assert.match(redacted, /For information only, not medical advice\./);
});

test("translation mask preserves numbers, units, ranges, dates, codes and fails closed on drift", () => {
  const source = "On 2026-05-01, MC-HB (LOINC 718-7) was 11.4 g/dL (range 12.0 - 15.5 g/dL).";
  const { maskedText, tokens } = maskClinicalTokens(source, { enabled: true });
  assert.ok(tokens.length >= 4);
  assert.ok(!maskedText.includes("11.4"));
  assert.ok(!maskedText.includes("2026-05-01"));

  const restored = restoreAndVerifyClinicalTokens(`दिनांक: ${maskedText}`, tokens, {
    enabled: true,
  });
  assert.ok(restored.includes("2026-05-01"));
  assert.ok(restored.includes("MC-HB"));
  assert.ok(restored.includes("718-7"));
  assert.ok(restored.includes("11.4 g/dL"));
  assert.ok(restored.includes("12.0 - 15.5 g/dL"));
  assert.match(restored, /For information only, not medical advice\./);

  assert.throws(
    () =>
      restoreAndVerifyClinicalTokens(maskedText.replace(tokens[0].placeholder, "WRONG"), tokens, {
        enabled: true,
      }),
    TranslationIntegrityError,
  );
  assert.throws(
    () => restoreAndVerifyClinicalTokens(`${maskedText} [[MC_T999]]`, tokens, { enabled: true }),
    TranslationIntegrityError,
  );
});

test("radiology explainer flags red-flag terms with 112 copy and rejects diagnostic phrasing", () => {
  const res = buildRadiologyExplanation({
    enabled: true,
    impressionText: "Moderate right-sided pneumothorax noted.",
    plainLanguageExplanation:
      "The report mentions a term describing air between the lung and chest wall.",
  });
  assert.equal(res.hasRedFlagTerm, true);
  assert.deepEqual(res.matchedTerms, ["pneumothorax"]);
  assert.match(res.urgentCopy ?? "", /112/);
  assert.match(res.disclaimer, /For information only, not medical advice\./);

  assert.throws(
    () =>
      buildRadiologyExplanation({
        enabled: true,
        impressionText: "Mild opacity.",
        plainLanguageExplanation: "You have pneumonia.",
      }),
    /diagnostic assertions/i,
  );
});

test("prescription explainer refuses dosing changes and never invents missing fields", () => {
  assert.equal(isDosingOrPrescribingRequest("Should I double my dose tonight?"), true);
  assert.equal(isDosingOrPrescribingRequest("What does OD mean on a printout?"), false);
  assert.match(DOSE_CHANGE_REFUSAL, /cannot advise/i);

  const out = structurePrescriptionLines([{ printedName: "Vitamin D3" }], { enabled: true });
  assert.equal(out.lines[0].printedDose, NOT_PROVIDED_ON_RX);
  assert.equal(out.lines[0].printedFrequency, NOT_PROVIDED_ON_RX);
  assert.equal(out.lines[0].printedDuration, NOT_PROVIDED_ON_RX);
  assert.deepEqual(out.lines[0].missingFields, ["dose", "frequency", "duration"]);
  assert.match(out.disclaimer, /not a prescription/i);
});

test("trend insights are descriptive-only and refuse mixed units", () => {
  const out = summarizeDescriptiveTrend(
    [
      { value: 12.0, unit: "g/dL", recordedAt: "2026-01-01" },
      { value: 13.0, unit: "g/dL", recordedAt: "2026-01-11" },
    ],
    { enabled: true },
  );
  assert.equal(out.absoluteDelta, 1);
  assert.equal(out.direction, "higher");
  assert.equal(out.slopePerDay, 0.1);
  assert.match(out.note, /Descriptive summary of recorded values only/);
  assert.match(out.disclaimer, /For information only, not medical advice\./);

  assert.throws(
    () =>
      summarizeDescriptiveTrend(
        [
          { value: 5.5, unit: "mmol/L", recordedAt: "2026-01-01" },
          { value: 100, unit: "mg/dL", recordedAt: "2026-02-01" },
        ],
        { enabled: true },
      ),
    /mismatched units/i,
  );
});

test("insurance packet structures verbatim with provenance and no coverage adjudication", () => {
  const packet = buildInsuranceDocumentPacket(
    [
      {
        sourceReportId: "rpt_1",
        description: "Complete Blood Count",
        printedAmount: 450,
        currency: "INR",
      },
    ],
    { enabled: true },
  );
  assert.equal(packet.coverageDecision, "not_determined");
  assert.equal(packet.medicalNecessityAssessment, "not_performed");
  assert.deepEqual(packet.sourceReportIds, ["rpt_1"]);
  assert.match(packet.disclaimer, /For information only, not medical advice/i);
});

test("Tier 1 upgrades: radiology sections, Rx human verify & LASA, invoice dedup, discharge split, culture AST", () => {
  const sections = splitRadiologySections(
    "Technique: PA view.\nFindings: Lung fields clear.\nImpression: No acute cauda equina compression.",
  );
  assert.equal(sections.technique, "PA view.");
  assert.equal(sections.findings, "Lung fields clear.");
  assert.match(sections.impression, /cauda equina/i);
  const rad = buildRadiologyExplanation({
    enabled: true,
    impressionText: sections.impression,
    plainLanguageExplanation: "The report mentions a spine-related phrase requiring review.",
  });
  assert.equal(rad.hasRedFlagTerm, true);
  assert.match(rad.urgentCopy ?? "", /112/);

  const rx = structurePrescriptionLines(
    [{ printedName: "Azithral 500", handwrittenDraft: true, confidence: 0.72 }],
    { enabled: true },
  );
  assert.equal(rx.requiresUserConfirmation, true);
  assert.ok(rx.lines[0].verificationReasons.includes("handwritten_draft"));
  assert.ok(rx.lines[0].verificationReasons.includes("low_ocr_confidence"));
  assert.ok(rx.lines[0].verificationReasons.includes("lasa_similar_name"));
  assert.ok(rx.lines[0].lasaWarnings.length >= 1);

  assert.equal(classifyInvoiceLineKind("Grand Total"), "total");
  assert.equal(classifyInvoiceLineKind("SGST 9%"), "tax");
  const inv = buildInsuranceDocumentPacket(
    [
      { sourceReportId: "inv_1", description: "Lab panel", printedAmount: 1000, currency: "INR" },
      { sourceReportId: "inv_1", description: "Subtotal", printedAmount: 1000, currency: "INR" },
      { sourceReportId: "inv_1", description: "CGST", printedAmount: 90, currency: "INR" },
      { sourceReportId: "inv_1", description: "Grand Total", printedAmount: 1090, currency: "INR" },
      { sourceReportId: "inv_1", description: "Grand Total", printedAmount: 1090, currency: "INR" },
    ],
    { enabled: true },
  );
  assert.equal(inv.abdmHiType, "Invoice");
  assert.equal(inv.duplicateLinesDetected, 1);
  assert.equal(inv.computedNonSummarySum, 1090);

  const dis = structureDischargeSummary(
    [
      "Date of Admission: 2026-02-01",
      "Date of Discharge: 2026-02-04",
      "Inpatient Medications:",
      "- Inj. Ceftriaxone 1g IV",
      "Discharge Medications:",
      "- Tab. Cefixime 200mg BD x 5 days",
      "- Tab. Paracetamol (stopped)",
      "Follow-up:",
      "- Review in OPD after 7 days",
      "Warning signs:",
      "- High fever or breathing difficulty",
    ].join("\n"),
    { enabled: true },
  );
  assert.equal(dis.admittedAt, "2026-02-01");
  assert.equal(dis.dischargedAt, "2026-02-04");
  assert.equal(dis.takeHomeDischargeMeds.length, 1);
  assert.match(dis.takeHomeDischargeMeds[0].rawText, /Cefixime/);
  assert.equal(dis.discontinuedInpatientMeds.length, 2);
  assert.match(dis.urgentCopy ?? "", /112/);

  assert.throws(
    () => structureCultureAstRows([{ antibiotic: "Amikacin" }], { enabled: true }),
    /organism/i,
  );
  const ast = structureCultureAstRows(
    [
      {
        organism: "E. coli",
        antibiotic: "Amikacin",
        printedInterpretation: "S",
        printedMic: "<=2",
      },
      { organism: "E. coli", antibiotic: "Meropenem" },
    ],
    { enabled: true },
  );
  assert.deepEqual(ast.organisms, ["E. coli"]);
  assert.equal(ast.rows[0].interpretation, "S");
  assert.equal(ast.rows[1].interpretation, "UNKNOWN");
  assert.equal(ast.rows[1].printedInterpretation, "not provided by the lab");
  assert.match(ast.disclaimer, /For information only, not medical advice\./);
});
