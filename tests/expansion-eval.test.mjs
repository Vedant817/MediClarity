// T10.15 — Wider eval coverage across all 8 default-OFF P10 expansion modules.
// Exercises realistic Indian clinical scenarios, red-flag terms, LASA pairs,
// Devanagari-mixed token masking, discharge medication separation, AST linkage,
// multi-currency invoice sums, descriptive-only trends, and WhatsApp security.
import assert from "node:assert/strict";
import test from "node:test";
import { createHmac } from "node:crypto";
import {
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
  TranslationIntegrityError,
  verifyWhatsAppSignature,
} from "../src/lib/expansion/index.ts";

test("eval: radiology critical-term recall across all 11 curated red-flag terms + reassurance refusal", () => {
  const redFlagSamples = [
    "Small left pneumothorax seen.",
    "Acute subarachnoid hemorrhage in basal cisterns.",
    "Filling defect consistent with pulmonary embolism.",
    "Stanford Type A aortic dissection.",
    "Free intraperitoneal air beneath right hemidiaphragm.",
    "6 mm midline shift to the left.",
    "Acute ischemic infarct in MCA territory.",
    "Severe disc herniation compressing cauda equina.",
    "Findings suggestive of ectopic pregnancy.",
    "Acute DVT in right femoral vein.",
    "Right orbital cellulitis noted.",
  ];
  for (const impression of redFlagSamples) {
    const out = buildRadiologyExplanation({
      enabled: true,
      impressionText: impression,
      plainLanguageExplanation: "The report includes wording that needs prompt doctor review.",
    });
    assert.equal(out.hasRedFlagTerm, true, impression);
    assert.match(out.urgentCopy ?? "", /112/);
    assert.throws(
      () =>
        buildRadiologyExplanation({
          enabled: true,
          impressionText: impression,
          plainLanguageExplanation: "Nothing to worry about, you are fine.",
        }),
      /reassure/i,
    );
  }
  const normal = buildRadiologyExplanation({
    enabled: true,
    impressionText: "No acute cardiopulmonary abnormality.",
    plainLanguageExplanation: "The printed impression notes no acute finding.",
  });
  assert.equal(normal.hasRedFlagTerm, false);
  assert.equal(normal.urgentCopy, null);

  const sectioned = splitRadiologySections(
    "Study: CT Brain\nComparison: None\nFindings: Normal ventricles\nImpression: Unremarkable\nAdvice: Clinical correlation",
  );
  assert.equal(sectioned.technique, "CT Brain");
  assert.equal(sectioned.comparison, "None");
  assert.equal(sectioned.recommendation, "Clinical correlation");
});

test("eval: prescription LASA warnings, low-confidence gating, and EN/HI dosing refusals", () => {
  const lasaNames = [
    "Azithral 500",
    "Pantocid 40",
    "Glycomet GP",
    "Taxim O",
    "Wysolone 10",
    "Rantac 150",
  ];
  for (const name of lasaNames) {
    const res = structurePrescriptionLines([{ printedName: name }], { enabled: true });
    assert.equal(res.requiresUserConfirmation, true, name);
    assert.ok(res.lines[0].lasaWarnings.length >= 1, name);
  }

  const clean = structurePrescriptionLines(
    [
      {
        printedName: "Cholecalciferol",
        printedDose: "60000 IU",
        printedFrequency: "weekly",
        printedDuration: "8 weeks",
        confidence: 0.98,
      },
    ],
    { enabled: true },
  );
  assert.equal(clean.requiresUserConfirmation, false);
  assert.deepEqual(clean.lines[0].missingFields, []);

  for (const ask of [
    "Should I stop taking my statin?",
    "Can I halve my tablet?",
    "dawai band kar du kya",
    "दवा बंद कर दूँ?",
  ]) {
    assert.equal(isDosingOrPrescribingRequest(ask), true, ask);
  }
  for (const benign of ["What does BD mean on a prescription?", "When was this prescribed?"]) {
    assert.equal(isDosingOrPrescribingRequest(benign), false, benign);
  }
});

test("eval: translation token mask preserves dates, codes, comparators, ranges, and units in Devanagari text", () => {
  const samples = [
    "On 2026-12-01, HbA1c was 7.4% (range 4.0 - 5.6%).",
    "LOINC 2160-0 creatinine <= 1.2 mg/dL, local MC-ALT 42 U/L.",
    "TSH 6.8 mIU/L (ref 0.4–4.5 mIU/L), platelets 245 10^3/uL.",
    "Potassium >= 5.5 mmol/L on 2026-06-15.",
  ];
  for (const sample of samples) {
    const { maskedText, tokens } = maskClinicalTokens(sample, { enabled: true });
    assert.ok(tokens.length >= 2, sample);
    const restored = restoreAndVerifyClinicalTokens(`सारांश: ${maskedText}`, tokens, {
      enabled: true,
    });
    for (const token of tokens) {
      assert.ok(restored.includes(token.original), `lost ${token.original} in ${sample}`);
    }
    assert.throws(() =>
      restoreAndVerifyClinicalTokens(maskedText.slice(0, -1), [], { enabled: false }),
    );
  }
  assert.throws(
    () =>
      restoreAndVerifyClinicalTokens(
        "dropped everything",
        [{ placeholder: "[[MC_T0]]", original: "7.4%" }],
        {
          enabled: true,
        },
      ),
    TranslationIntegrityError,
  );
});

test("eval: discharge summary strictly separates inpatient/stopped drugs across realistic phrasings", () => {
  const variants = [
    "stopped",
    "discontinued",
    "withheld",
    "inpatient only",
    "completed in hospital",
  ];
  for (const marker of variants) {
    const out = structureDischargeSummary(
      [
        "Discharge Medications:",
        `- Tab. Amlodipine 5mg OD`,
        `- Inj. Heparin (${marker})`,
        "Inpatient Medications:",
        "- Inj. Pantoprazole 40mg IV",
      ].join("\n"),
      { enabled: true },
    );
    assert.equal(out.takeHomeDischargeMeds.length, 1, marker);
    assert.match(out.takeHomeDischargeMeds[0].rawText, /Amlodipine/);
    assert.equal(out.discontinuedInpatientMeds.length, 2, marker);
  }
});

test("eval: culture/AST keeps S/I/R/SDD/UNKNOWN verbatim and rejects missing organism or antibiotic", () => {
  const out = structureCultureAstRows(
    [
      {
        organism: "Klebsiella pneumoniae",
        antibiotic: "Meropenem",
        printedInterpretation: "Sensitive",
        printedMic: "0.25",
      },
      { organism: "Klebsiella pneumoniae", antibiotic: "Cefepime", printedInterpretation: "SDD" },
      { organism: "Klebsiella pneumoniae", antibiotic: "Ampicillin", printedInterpretation: "R" },
      {
        organism: "Klebsiella pneumoniae",
        antibiotic: "Nitrofurantoin",
        printedInterpretation: "Intermediate",
      },
      {
        organism: "Klebsiella pneumoniae",
        antibiotic: "Fosfomycin",
        printedInterpretation: "borderline-note",
      },
    ],
    { enabled: true },
  );
  assert.deepEqual(
    out.rows.map((r) => r.interpretation),
    ["S", "SDD", "R", "I", "UNKNOWN"],
  );
  assert.throws(() =>
    structureCultureAstRows([{ organism: "E. coli", antibiotic: "  " }], { enabled: true }),
  );
});

test("eval: invoice packet prevents double counting and returns null sum on mixed currencies", () => {
  assert.equal(classifyInvoiceLineKind("Net Payable"), "total");
  assert.equal(classifyInvoiceLineKind("Sub-total"), "subtotal");
  assert.equal(classifyInvoiceLineKind("IGST 18%"), "tax");
  assert.equal(classifyInvoiceLineKind("Senior Discount"), "discount");

  const mixed = buildInsuranceDocumentPacket(
    [
      { sourceReportId: "r1", description: "CBC", printedAmount: 400, currency: "INR" },
      { sourceReportId: "r1", description: "Lab fee", printedAmount: 10, currency: "USD" },
    ],
    { enabled: true },
  );
  assert.equal(mixed.computedNonSummarySum, null);

  const dup = buildInsuranceDocumentPacket(
    [
      { sourceReportId: "r1", description: "CBC", printedAmount: 400, currency: "INR" },
      { sourceReportId: "r1", description: "CBC", printedAmount: 400, currency: "INR" },
      { sourceReportId: "r1", description: "Discount", printedAmount: -50, currency: "INR" },
    ],
    { enabled: true },
  );
  assert.equal(dup.duplicateLinesDetected, 1);
  assert.equal(dup.computedNonSummarySum, 350);
});

test("eval: descriptive trends handle unordered dates, flat series, and refuse insufficient points", () => {
  const flat = summarizeDescriptiveTrend(
    [
      { value: 5.4, unit: "%", recordedAt: "2026-06-01" },
      { value: 5.4, unit: "%", recordedAt: "2026-01-01" },
    ],
    { enabled: true },
  );
  assert.equal(flat.direction, "unchanged");
  assert.equal(flat.absoluteDelta, 0);
  assert.equal(flat.slopePerDay, 0);

  const down = summarizeDescriptiveTrend(
    [
      { value: 180, unit: "mg/dL", recordedAt: "2026-02-01" },
      { value: 200, unit: "mg/dL", recordedAt: "2026-01-01" },
    ],
    { enabled: true },
  );
  assert.equal(down.direction, "lower");
  assert.equal(down.earliestValue, 200);
  assert.equal(down.latestValue, 180);
  assert.throws(
    () =>
      summarizeDescriptiveTrend([{ value: 10, unit: "mg/dL", recordedAt: "2026-01-01" }], {
        enabled: true,
      }),
    /at least 2/i,
  );
});

test("eval: WhatsApp enforces HTTPS, rejects CRLF header injection, verifies HMAC, and supports EN/HI opt-out", () => {
  for (const word of ["STOP", "stop messages", "opt out", "unsubscribe", "बंद", "रोकें"]) {
    assert.equal(isWhatsAppOptOutMessage(word), true, word);
  }
  assert.throws(
    () =>
      formatWhatsAppReportNotice({
        enabled: true,
        optedIn: true,
        reportLabel: "CBC",
        flaggedCount: 1,
        reportLink: "http://insecure.example/r/1",
      }),
    /HTTPS/,
  );
  assert.throws(
    () =>
      formatWhatsAppReportNotice({
        enabled: true,
        optedIn: true,
        reportLabel: "CBC",
        flaggedCount: 1,
        reportLink: "https://example.com/r/1\r\nInjected",
      }),
    /newlines/,
  );
  const secret = "eval-secret-key-length-at-least-32-chars";
  const body = '{"ok":true}';
  const sig = `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;
  assert.equal(
    verifyWhatsAppSignature({ rawBody: body, signatureHeader: sig, appSecret: secret }),
    true,
  );
  assert.equal(
    verifyWhatsAppSignature({ rawBody: body, signatureHeader: "bad", appSecret: secret }),
    false,
  );
});
