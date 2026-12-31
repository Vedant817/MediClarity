import mongoose, { Schema } from "mongoose";

/**
 * F08 medical document (Stage 5): a stored original document that
 * is deliberately NOT a lab report. Uploads land in a distinct
 * storage folder and this collection — never in Report/LabResult —
 * so document-only material can never leak into trends, packets,
 * or lab extraction. Interpretation is disabled by default: the
 * type starts "unknown" (heuristic suggestion only) until the
 * owner confirms it, and prescription items are transcribed
 * verbatim for owner review before anything reaches Medications
 * (and then only as pending mentions through the M01 confirm flow).
 */
export const DOCUMENT_TYPES = [
  "prescription",
  "discharge_summary",
  "consultation_note",
  "vaccination_certificate",
  "radiology_text",
  "pathology",
  "bill_insurance",
  "dental_eye",
  "unknown",
] as const;
export type DocumentType = (typeof DOCUMENT_TYPES)[number];

export const DOCUMENT_STATUSES = ["stored", "classified"] as const;
export type DocumentStatus = (typeof DOCUMENT_STATUSES)[number];

export const PRESCRIPTION_ITEM_CERTAINTIES = ["clear", "unclear"] as const;
export type PrescriptionItemCertainty = (typeof PRESCRIPTION_ITEM_CERTAINTIES)[number];

const PrescriptionItemSchema = new Schema(
  {
    /** Exactly as written on the document — never normalized away. */
    printedText: { type: String, required: true, trim: true, maxlength: 500 },
    name: { type: String, trim: true, maxlength: 200 },
    /** Printed strength text, transcribed only — never interpreted. */
    strength: { type: String, trim: true, maxlength: 100 },
    frequency: { type: String, trim: true, maxlength: 160 },
    instructions: { type: String, trim: true, maxlength: 500 },
    /** "unclear" (e.g. doubtful handwriting) can never reach Medications. */
    certainty: { type: String, enum: [...PRESCRIPTION_ITEM_CERTAINTIES], default: "clear" },
    page: { type: Number },
  },
  { _id: false },
);

const PrescriptionSchema = new Schema(
  {
    version: { type: Number, default: 1 },
    captureState: {
      type: String,
      enum: ["unreviewed", "reviewed"],
      default: "unreviewed",
      index: true,
    },
    items: { type: [PrescriptionItemSchema], default: [] },
  },
  { _id: false },
);

const DischargeInstructionSchema = new Schema(
  {
    /** Clinician instruction exactly as written — never paraphrased into advice. */
    printedText: { type: String, required: true, trim: true, maxlength: 1000 },
    certainty: { type: String, enum: [...PRESCRIPTION_ITEM_CERTAINTIES], default: "clear" },
    page: { type: Number },
  },
  { _id: false },
);

const DischargeFollowUpSchema = new Schema(
  {
    /** Follow-up text exactly as written on the discharge summary. */
    printedText: { type: String, required: true, trim: true, maxlength: 500 },
    /** Owner-entered proposed day (YYYY-MM-DD); never inferred from relative wording. */
    proposedDay: { type: String, trim: true, maxlength: 10, default: null },
    /** Only owner-approved follow-ups may become tasks (F10). */
    approved: { type: Boolean, default: false },
  },
  { _id: false },
);

const DischargeSchema = new Schema(
  {
    version: { type: Number, default: 1 },
    captureState: {
      type: String,
      enum: ["unreviewed", "reviewed"],
      default: "unreviewed",
      index: true,
    },
    admissionDate: { type: String, trim: true, maxlength: 10, default: null },
    dischargeDate: { type: String, trim: true, maxlength: 10, default: null },
    instructions: { type: [DischargeInstructionSchema], default: [] },
    followUps: { type: [DischargeFollowUpSchema], default: [] },
  },
  { _id: false },
);

const MedicalDocumentSchema = new Schema(
  {
    userId: { type: String, required: true, index: true },
    /** F01 subject profile (write-resolved at upload; null = self). */
    profileId: { type: Schema.Types.ObjectId, ref: "Profile", default: null, index: true },
    documentType: {
      type: String,
      enum: [...DOCUMENT_TYPES],
      default: "unknown",
      index: true,
    },
    status: { type: String, enum: [...DOCUMENT_STATUSES], default: "stored", index: true },
    sourceKind: { type: String, enum: ["upload"], required: true, default: "upload" },
    fileUrl: { type: String },
    storageId: { type: String },
    storageResourceType: { type: String },
    originalFilename: { type: String, trim: true, maxlength: 255 },
    mimeType: { type: String, trim: true, maxlength: 100 },
    /** Heuristic suggestion only — never counted as classification. */
    suggestedType: { type: String, enum: [...DOCUMENT_TYPES], default: null },
    classificationConfirmed: { type: Boolean, default: false },
    consentConfirmedAt: { type: Date, required: true },
    prescription: { type: PrescriptionSchema, default: () => ({}) },
    discharge: { type: DischargeSchema, default: () => ({}) },
    reviewedAt: { type: Date, default: null },
  },
  { timestamps: true },
);

MedicalDocumentSchema.index({ userId: 1, documentType: 1, createdAt: -1 });

export type IMedicalDocument = InstanceType<typeof mongoose.Model>;
const MedicalDocument =
  mongoose.models.MedicalDocument || mongoose.model("MedicalDocument", MedicalDocumentSchema);

export default MedicalDocument;
