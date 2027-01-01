/**
 * F08 document organizer helpers (Stage 5, plan §8): a deliberately
 * weak filename/mime classifier whose only honest output besides a
 * suggestion is "unknown". Suggestions never confirm a type — the
 * owner confirms (or corrects) classification explicitly, and
 * until then the document stays unclassified with interpretation
 * disabled. No OCR/LLM runs on this path in the first slice.
 */
import {
  DOCUMENT_TYPES,
  PATHOLOGY_REPORT_STATES,
  DENTAL_EYE_SPECIALTIES,
  type DocumentType,
} from "../models/medicalDocument.ts";

export { DOCUMENT_TYPES, PATHOLOGY_REPORT_STATES, DENTAL_EYE_SPECIALTIES };
export type { DocumentType };

const FILENAME_SIGNALS: Array<{ type: DocumentType; pattern: RegExp }> = [
  { type: "prescription", pattern: /prescription|(^|[^a-zA-Z])rx([^a-zA-Z]|$)/i },
  { type: "discharge_summary", pattern: /discharge/i },
  { type: "consultation_note", pattern: /consult/i },
  { type: "vaccination_certificate", pattern: /vaccin/i },
  { type: "radiology_text", pattern: /radiolog|x[\s-]?ray|mri|ct[\s-]?scan/i },
  { type: "pathology", pattern: /patholog|biopsy|histopath/i },
  { type: "bill_insurance", pattern: /\bbill\b|invoice|insurance|claim/i },
  { type: "dental_eye", pattern: /dental|ophthalm|\beye\b/i },
];

export function classifyDocumentHeuristic(input: {
  filename?: string | null;
  mimeType?: string | null;
}): { suggestedType: DocumentType | null; signals: string[] } {
  const filename = (input.filename ?? "").trim();
  for (const { type, pattern } of FILENAME_SIGNALS) {
    if (pattern.test(filename)) {
      return { suggestedType: type, signals: ["filename"] };
    }
  }
  void input.mimeType;
  return { suggestedType: null, signals: [] };
}

export function serializeMedicalDocument(doc: {
  _id: unknown;
  userId: string;
  profileId?: unknown;
  documentType: string;
  status: string;
  sourceKind: string;
  fileUrl?: string | null;
  storageId?: string | null;
  storageResourceType?: string | null;
  originalFilename?: string | null;
  mimeType?: string | null;
  suggestedType?: string | null;
  classificationConfirmed?: boolean;
  consentConfirmedAt?: Date | null;
  prescription?: {
    version?: number;
    captureState?: string;
    items?: Array<Record<string, unknown>>;
  } | null;
  discharge?: {
    version?: number;
    captureState?: string;
    admissionDate?: string | null;
    dischargeDate?: string | null;
    instructions?: Array<Record<string, unknown>>;
    followUps?: Array<Record<string, unknown>>;
  } | null;
  consultation?: {
    version?: number;
    captureState?: string;
    clinicianText?: string;
    visitDate?: string | null;
    followUps?: Array<Record<string, unknown>>;
  } | null;
  vaccination?: {
    version?: number;
    captureState?: string;
    doses?: Array<Record<string, unknown>>;
  } | null;
  radiology?: {
    version?: number;
    captureState?: string;
    studyDate?: string | null;
    sections?: Array<Record<string, unknown>>;
  } | null;
  pathology?: {
    version?: number;
    captureState?: string;
    specimenPrintedText?: string;
    reportState?: string;
    addendumOfId?: unknown;
    sections?: Array<Record<string, unknown>>;
  } | null;
  billing?: {
    version?: number;
    captureState?: string;
    documentDate?: string | null;
    receiptRefPrintedText?: string | null;
    paymentNotePrintedText?: string | null;
    entries?: Array<Record<string, unknown>>;
  } | null;
  dentalEye?: {
    version?: number;
    captureState?: string;
    specialty?: string;
    recordDate?: string | null;
    entries?: Array<Record<string, unknown>>;
  } | null;
  reviewedAt?: Date | null;
  sourceDocumentId?: unknown;
  pageRange?: { fromPage?: number; toPage?: number } | null;
  createdAt?: Date;
  updatedAt?: Date;
}) {
  return {
    id: String(doc._id),
    profileId: doc.profileId ? String(doc.profileId) : null,
    documentType: doc.documentType,
    status: doc.status,
    sourceKind: doc.sourceKind,
    originalFilename: doc.originalFilename ?? null,
    mimeType: doc.mimeType ?? null,
    suggestedType: doc.suggestedType ?? null,
    classificationConfirmed: doc.classificationConfirmed === true,
    consentConfirmedAt: doc.consentConfirmedAt
      ? new Date(doc.consentConfirmedAt).toISOString()
      : null,
    prescription: doc.prescription
      ? {
          version: doc.prescription.version ?? 1,
          captureState: doc.prescription.captureState ?? "unreviewed",
          items: doc.prescription.items ?? [],
        }
      : null,
    discharge: doc.discharge
      ? {
          version: doc.discharge.version ?? 1,
          captureState: doc.discharge.captureState ?? "unreviewed",
          admissionDate: doc.discharge.admissionDate ?? null,
          dischargeDate: doc.discharge.dischargeDate ?? null,
          instructions: doc.discharge.instructions ?? [],
          followUps: doc.discharge.followUps ?? [],
        }
      : null,
    consultation: doc.consultation
      ? {
          version: doc.consultation.version ?? 1,
          captureState: doc.consultation.captureState ?? "unreviewed",
          clinicianText: doc.consultation.clinicianText ?? "",
          visitDate: doc.consultation.visitDate ?? null,
          followUps: doc.consultation.followUps ?? [],
        }
      : null,
    vaccination: doc.vaccination
      ? {
          version: doc.vaccination.version ?? 1,
          captureState: doc.vaccination.captureState ?? "unreviewed",
          doses: doc.vaccination.doses ?? [],
        }
      : null,
    radiology: doc.radiology
      ? {
          version: doc.radiology.version ?? 1,
          captureState: doc.radiology.captureState ?? "unreviewed",
          studyDate: doc.radiology.studyDate ?? null,
          sections: doc.radiology.sections ?? [],
        }
      : null,
    pathology: doc.pathology
      ? {
          version: doc.pathology.version ?? 1,
          captureState: doc.pathology.captureState ?? "unreviewed",
          specimenPrintedText: doc.pathology.specimenPrintedText ?? "",
          reportState: doc.pathology.reportState ?? "final",
          addendumOfId: doc.pathology.addendumOfId ? String(doc.pathology.addendumOfId) : null,
          sections: doc.pathology.sections ?? [],
        }
      : null,
    billing: doc.billing
      ? {
          version: doc.billing.version ?? 1,
          captureState: doc.billing.captureState ?? "unreviewed",
          documentDate: doc.billing.documentDate ?? null,
          receiptRefPrintedText: doc.billing.receiptRefPrintedText ?? null,
          paymentNotePrintedText: doc.billing.paymentNotePrintedText ?? null,
          entries: doc.billing.entries ?? [],
        }
      : null,
    dentalEye: doc.dentalEye
      ? {
          version: doc.dentalEye.version ?? 1,
          captureState: doc.dentalEye.captureState ?? "unreviewed",
          specialty: doc.dentalEye.specialty ?? "unknown",
          recordDate: doc.dentalEye.recordDate ?? null,
          entries: doc.dentalEye.entries ?? [],
        }
      : null,
    reviewedAt: doc.reviewedAt ? new Date(doc.reviewedAt).toISOString() : null,
    sourceDocumentId: doc.sourceDocumentId ? String(doc.sourceDocumentId) : null,
    pageRange: doc.pageRange
      ? { fromPage: doc.pageRange.fromPage, toPage: doc.pageRange.toPage }
      : null,
    hasOriginal: Boolean(doc.storageId || doc.fileUrl),
    createdAt: doc.createdAt ? new Date(doc.createdAt).toISOString() : null,
    updatedAt: doc.updatedAt ? new Date(doc.updatedAt).toISOString() : null,
  };
}
