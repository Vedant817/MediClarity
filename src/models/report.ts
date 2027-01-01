import mongoose, { Document, Schema } from "mongoose";
import { extractionPipelineSchema, type ExtractionPipeline } from "./extractionPipeline.ts";

export interface IReportVisualization {
  organId: string;
  subRegion?: string | null;
  relatedTo?: string | null;
  confidence: number;
  evidence: string[];
  laterality: string;
  computedAt: Date;
}

export interface IReport extends Document {
  _id: mongoose.Types.ObjectId;
  pipeline?: ExtractionPipeline;
  userId: string;
  /** F01 subject profile; absent/null = account holder's own profile. */
  profileId?: mongoose.Types.ObjectId | null;
  fileUrl?: string;
  /** Storage object id (Cloudinary public_id / S3 key) for purge + signed reads. Absent on legacy rows (parsed from fileUrl). */
  storageId?: string;
  storageResourceType?: string;
  summary: string;
  /**
   * Perf: list-view excerpt persisted at write time (toPlainExcerpt,
   * <=220 chars) so list routes never read the full summary just to
   * cut it down. Absent on pre-field rows; list routes fall back to
   * deriving from `summary` for those. Envelope-encrypted with
   * `summary` (ENCRYPTED_PHI_FIELDS) — hence no maxlength here:
   * Mongoose would validate the ciphertext length, not the plaintext.
   */
  summaryExcerpt?: string;
  // Absent on pre-flag documents means "not flagged" (older template
  // fallbacks are indistinguishable) - not "confirmed model summary".
  summaryDegraded?: boolean;
  summaryDegradationReason?: string;
  /**
   * C02 artifact revisions: `labsVersion` increments on every committed
   * lab correction; `summaryLabsVersion` is the labsVersion the stored
   * summary was generated from. summaryLabsVersion !== labsVersion
   * means the summary prose predates the latest correction (stale).
   * Legacy rows without either field read as 0/0 (unknown, not stale).
   */
  labsVersion?: number;
  summaryLabsVersion?: number;
  /** U07: an existing report this upload strongly overlaps (review prompt only, never merged). */
  possibleDuplicateOf?: mongoose.Types.ObjectId;
  /** D01 deletion fence: set the moment single-report deletion starts; reads treat the report as gone. */
  deletedAt?: Date | null;
  /**
   * B01 durable ingest stage receipts: when each stage completed for
   * this report, plus the typed extraction outcome (U06). Timestamps
   * are backfilled at persist from the in-request checkpoints; a
   * crash before persist leaves no report (quota reservation expiry
   * reconciles), never a silently-partial one.
   */
  ingestStages?: {
    receivedAt?: Date;
    textReadyAt?: Date;
    extractedAt?: Date;
    summarizedAt?: Date;
    persistedAt?: Date;
    extractionOutcome?: string;
  };
  ocr: string;
  labResults: mongoose.Types.ObjectId[];
  sourceLab?: string;
  sourceCountry?: string;
  reportDate?: Date;
  /** sha256 of validated upload bytes; duplicate detection key (Goal 5/7). */
  fileHash?: string;
  /** Printed patient name shares no token with the account profile name. */
  patientMismatch?: boolean;
  /** pregnancy_mentioned | pediatric_patient | elderly_patient (display flags only). */
  sensitivityFlags?: string[];
  visualizations: IReportVisualization[];
  createdAt: Date;
  updatedAt: Date;
}

const ReportSchema = new Schema<IReport>(
  {
    pipeline: { type: extractionPipelineSchema, immutable: true },
    userId: { type: String, required: true, index: true },
    /**
     * F01 subject contract: the family Profile this report belongs
     * to. Null/absent = the account holder's own ("self") profile —
     * every legacy report. Set only via server-validated subject
     * resolution at ingest; never trusted from the client as-is.
     */
    profileId: { type: Schema.Types.ObjectId, ref: "Profile", default: null, index: true },
    fileUrl: { type: String },
    storageId: String,
    storageResourceType: String,
    summary: { type: String, required: true },
    summaryExcerpt: { type: String },
    summaryDegraded: { type: Boolean, default: false },
    summaryDegradationReason: { type: String, trim: true, maxlength: 80 },
    labsVersion: { type: Number, default: 0 },
    summaryLabsVersion: { type: Number, default: 0 },
    possibleDuplicateOf: { type: Schema.Types.ObjectId, ref: "Report" },
    deletedAt: { type: Date, default: null, index: true },
    ingestStages: {
      type: new Schema(
        {
          receivedAt: Date,
          textReadyAt: Date,
          extractedAt: Date,
          summarizedAt: Date,
          persistedAt: Date,
          extractionOutcome: {
            type: String,
            enum: ["ok", "partial", "no-results", "malformed", "unparseable"],
          },
        },
        { _id: false },
      ),
      required: false,
    },
    ocr: { type: String, required: true },
    labResults: [{ type: Schema.Types.ObjectId, ref: "LabResult" }],
    sourceLab: { type: String, trim: true, maxlength: 160 },
    sourceCountry: { type: String, trim: true, maxlength: 80 },
    reportDate: { type: Date, index: true },
    fileHash: { type: String, index: true },
    patientMismatch: { type: Boolean, default: false },
    sensitivityFlags: { type: [String], default: [] },
    visualizations: {
      type: [
        {
          organId: { type: String, required: true },
          subRegion: { type: String, default: null },
          relatedTo: { type: String, default: null },
          confidence: { type: Number, required: true, min: 0, max: 1 },
          evidence: { type: [String], default: [] },
          laterality: { type: String, default: "unknown" },
          computedAt: { type: Date, default: Date.now },
        },
      ],
      default: [],
    },
    createdAt: { type: Date, default: Date.now },
    updatedAt: { type: Date, default: Date.now },
  },
  { timestamps: true },
);

// Hot list paths sort one tenant's reports: getReports + dashboard-data use
// { createdAt: -1 }, chat context (user-data, chat, patient-context) uses
// { reportDate: -1, createdAt: -1 }. Without these the sorts run over the
// tenant's whole history in memory on every dashboard/chat load.
ReportSchema.index({ userId: 1, createdAt: -1 }, { name: "userCreatedAt" });
// F-SU-182: health-task incomplete-reports scan filters by
// extractionOutcome under the tenant/deletedAt prefix.
ReportSchema.index(
  { userId: 1, deletedAt: 1, "ingestStages.extractionOutcome": 1, createdAt: -1 },
  { name: "userIncompleteReports" },
);
ReportSchema.index({ userId: 1, reportDate: -1, createdAt: -1 }, { name: "userReportDateCreated" });
ReportSchema.index(
  { userId: 1, fileHash: 1 },
  {
    unique: true,
    name: "fileHashPartialIndex",
    // Partial: only string hashes are constrained. Legacy rows have no
    // fileHash (null/absent) and must not collide (measured in CI:
    // sparse unique indexed nulls and broke multi-report seeding).
    partialFilterExpression: { fileHash: { $type: "string" } },
  },
);

const Report =
  (mongoose.models.Report as mongoose.Model<IReport> | undefined) ||
  mongoose.model<IReport>("Report", ReportSchema);
export default Report;
