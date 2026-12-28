// ADR-0043 — Canonical multi-modal medical document kinds and deterministic classifier.
// Pure, zero-LLM classification using magic bytes, file metadata, and text headers.

export const DOCUMENT_KINDS = [
  "lab_report",
  "radiology_report",
  "dicom_study",
  "prescription",
  "discharge_summary",
  "culture_ast",
  "ecg",
  "spirometry",
  "pathology",
  "immunization",
  "invoice",
  "wellness",
  "genomics",
  "hl7_oru",
  "fhir_bundle",
  "unknown",
] as const;

export type DocumentKind = (typeof DOCUMENT_KINDS)[number];

export type DocumentTrack = "A_NON_DIAGNOSTIC" | "B_OUT_OF_SCOPE_SAMD";

export interface DocumentClassification {
  readonly kind: DocumentKind;
  readonly confidence: "high" | "medium" | "low";
  readonly reason: string;
  readonly track: DocumentTrack;
}

export interface ClassifyDocumentInput {
  readonly bytes?: Uint8Array;
  readonly mime?: string;
  readonly filename?: string;
  readonly text?: string;
}

function isDicomMagic(bytes: Uint8Array | undefined): boolean {
  if (!bytes || bytes.length < 132) return false;
  return bytes[128] === 0x44 && bytes[129] === 0x49 && bytes[130] === 0x43 && bytes[131] === 0x4d;
}

function textPrefix(bytes: Uint8Array | undefined, maxBytes = 4096): string {
  if (!bytes || bytes.length === 0) return "";
  const slice = bytes.subarray(0, Math.min(bytes.length, maxBytes));
  return new TextDecoder("utf-8", { fatal: false }).decode(slice);
}

/**
 * Deterministically classify an uploaded medical file without calling any LLM.
 * Track A indicates non-diagnostic document/metadata understanding or read-only
 * viewing (never autonomous pixel/waveform diagnosis — Playbook §1 N1).
 */
export function classifyDocumentKind(input: ClassifyDocumentInput): DocumentClassification {
  const mime = (input.mime ?? "").trim().toLowerCase();
  const filename = (input.filename ?? "").trim().toLowerCase();
  const text = (input.text ?? textPrefix(input.bytes)).trim();

  // 1. Exact binary / structured-format headers (highest confidence).
  if (
    isDicomMagic(input.bytes) ||
    mime === "application/dicom" ||
    /\.(?:dcm|dicom)$/.test(filename)
  ) {
    return {
      kind: "dicom_study",
      confidence: "high",
      reason: "DICOM header or extension detected (read-only viewing only; no pixel diagnosis)",
      track: "A_NON_DIAGNOSTIC",
    };
  }

  if (text.startsWith("MSH|") || mime === "application/hl7-v2" || /\.hl7$/.test(filename)) {
    return {
      kind: "hl7_oru",
      confidence: "high",
      reason: "HL7 v2 MSH header detected",
      track: "A_NON_DIAGNOSTIC",
    };
  }

  if (
    mime === "application/fhir+json" ||
    (text.startsWith("{") &&
      /"resourceType"\s*:\s*"(?:Bundle|DiagnosticReport|Observation)"/.test(text))
  ) {
    return {
      kind: "fhir_bundle",
      confidence: "high",
      reason: "FHIR R4 JSON resourceType detected",
      track: "A_NON_DIAGNOSTIC",
    };
  }

  if (/^##fileformat=VCF/im.test(text) || /\.vcf(?:\.gz)?$/.test(filename)) {
    return {
      kind: "genomics",
      confidence: "high",
      reason: "VCF header or extension detected",
      track: "A_NON_DIAGNOSTIC",
    };
  }

  const hay = `${filename}\n${text.slice(0, 8000)}`;

  // 2. Specialized document text signatures (conservative keyword cues).
  if (
    /\b(?:date of admission|date of discharge|discharge summary|discharge medications?|hospital course|condition at discharge)\b/i.test(
      hay,
    )
  ) {
    return {
      kind: "discharge_summary",
      confidence: "high",
      reason: "Discharge summary section headers detected",
      track: "A_NON_DIAGNOSTIC",
    };
  }

  if (
    /\b(?:antibiogram|susceptibility|colony count|organism isolated|culture (?:and|&) sensitivity|mic\s*\(mcg|esbl)\b/i.test(
      hay,
    ) &&
    /\b(?:sensitive|resistant|intermediate|s\/i\/r|amikacin|ciprofloxacin|meropenem|cef(?:triaxone|epime))\b/i.test(
      hay,
    )
  ) {
    return {
      kind: "culture_ast",
      confidence: "high",
      reason: "Microbiology culture and susceptibility table detected",
      track: "A_NON_DIAGNOSTIC",
    };
  }

  if (
    /\b(?:tax invoice|itemized bill|bill no\.?|gstin|cgst|sgst|final bill|hospital bill|pharmacy receipt|eob|explanation of benefits)\b/i.test(
      hay,
    )
  ) {
    return {
      kind: "invoice",
      confidence: "high",
      reason: "Invoice / billing keywords detected",
      track: "A_NON_DIAGNOSTIC",
    };
  }

  if (
    /\b(?:histopathology|cytopathology|biopsy|fnac|pap smear|gross examination|microscopic examination|immunohistochemistry|er\/pr\/her2|ki-67)\b/i.test(
      hay,
    )
  ) {
    return {
      kind: "pathology",
      confidence: "medium",
      reason: "Pathology / cytology terminology detected",
      track: "A_NON_DIAGNOSTIC",
    };
  }

  if (
    /\b(?:x-?ray|chest pa|ct scan|mri|pet-?ct|ultrasound|usg|sonography|mammography|bi-?rads|ti-?rads|dexa|t-score|opg|cbct)\b/i.test(
      hay,
    ) &&
    /\b(?:impression|findings|technique|opinion|conclusion|radiolog)\b/i.test(hay)
  ) {
    return {
      kind: "radiology_report",
      confidence: "high",
      reason: "Radiology modality and report section headers detected",
      track: "A_NON_DIAGNOSTIC",
    };
  }

  if (
    /\b(?:rx\b|prescription|tab\.|cap\.|syp\.|inj\.|od\b|bd\b|tds\b|qid\b|sos\b|prescribing doctor)\b/i.test(
      hay,
    )
  ) {
    return {
      kind: "prescription",
      confidence: "medium",
      reason: "Prescription notation detected (handwritten drafts require human confirmation)",
      track: "A_NON_DIAGNOSTIC",
    };
  }

  if (
    /\b(?:12-?lead ecg|electrocardiogram|holter|tmt|echocardiogram|qrs\s+duration|qt\/qtc|pr\s+interval|lvef|ejection fraction)\b/i.test(
      hay,
    )
  ) {
    return {
      kind: "ecg",
      confidence: "medium",
      reason: "Cardiology ECG/Echo printed measurements detected (no waveform diagnosis)",
      track: "A_NON_DIAGNOSTIC",
    };
  }

  if (/\b(?:spirometry|pulmonary function|fev1|fvc|fev1\/fvc|bronchodilator|pefr)\b/i.test(hay)) {
    return {
      kind: "spirometry",
      confidence: "medium",
      reason: "Spirometry / PFT keywords detected",
      track: "A_NON_DIAGNOSTIC",
    };
  }

  if (
    /\b(?:immunization|vaccination|vaccine|cowin|dose\s+[12]|booster|lot\s+no\.?|batch\s+no\.?)\b/i.test(
      hay,
    )
  ) {
    return {
      kind: "immunization",
      confidence: "medium",
      reason: "Immunization / vaccine record keywords detected",
      track: "A_NON_DIAGNOSTIC",
    };
  }

  if (/\b(?:cgm|time in range|agp|blood glucose csv|edf\+|sleep study|ahi\b|cpap)\b/i.test(hay)) {
    return {
      kind: "wellness",
      confidence: "medium",
      reason: "CGM / wearable / sleep record cue detected",
      track: "A_NON_DIAGNOSTIC",
    };
  }

  if (
    /\b(?:hemoglobin|haemoglobin|hba1c|cbc|lipid profile|tsh|creatinine|reference range|biological ref)\b/i.test(
      hay,
    )
  ) {
    return {
      kind: "lab_report",
      confidence: "medium",
      reason: "Laboratory report keywords detected",
      track: "A_NON_DIAGNOSTIC",
    };
  }

  return {
    kind: "unknown",
    confidence: "low",
    reason: "No deterministic modality signature matched",
    track: "A_NON_DIAGNOSTIC",
  };
}
