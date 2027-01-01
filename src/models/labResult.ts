import mongoose, { Document, Schema } from "mongoose";
import { extractionPipelineSchema, type ExtractionPipeline } from "./extractionPipeline.ts";
import type { LoincReviewState } from "@/lib/loinc";

export interface ILabResult extends Document {
  lastCorrectionId?: mongoose.Types.ObjectId;
  pipeline?: ExtractionPipeline;
  userId: string;
  /** F01 subject profile, denormalized from the parent report. */
  profileId?: mongoose.Types.ObjectId | null;
  /** F12 import source identity (res:<id> or computed key); absent for local reports. */
  fhirSourceIdentity?: string;
  /** F12 import source revision (meta.versionId) for dedupe. */
  fhirSourceRevision?: string;
  reportId: mongoose.Types.ObjectId;
  /** From `{ timestamps: true }`: when the row was written. */
  createdAt?: Date;
  updatedAt?: Date;
  test: string;
  canonicalName: string;
  value: number;
  unit?: string;
  /** T4.4: UCUM form of the stored unit, when readable. */
  ucumUnit?: string;
  /** T4.4: value in the curated row's canonical unit, for trends. */
  canonicalValue?: number;
  refMin?: number;
  refMax?: number;
  /** P4 T4.5: the printed range cell, verbatim. */
  refText?: string;
  /** P4 T4.5: every band of a multi-band cell. */
  refBands?: Array<{ label: string; text: string; min?: number; max?: number }>;
  /** P4 T4.5: the band selected from a printed age/sex. */
  bandLabel?: string;
  /** P4 T4.5: the document's own flag (provenance only). */
  flagAsPrinted?: "normal" | "high" | "low";
  /** P4 T4.5: the printed flag disagrees with the computed one. */
  flagDiscrepancy?: boolean;
  flag: "normal" | "high" | "low" | "unknown";
  /** R01 grounding verdict: false when the value was not found on its own source row. */
  valueGrounded?: boolean;
  sourceSpan?: { page: number; x: number; y: number; w: number; h: number; quote: string };
  confidence?: "text" | "ocr" | "corrected";
  unitConflict?: boolean;
  date: Date;
  source: string;
  sourceLab?: string;
  sourceCountry?: string;
  loinc?: string;
  /** P4: review state of `loinc` — see src/lib/loinc.ts. */
  loincReview?: LoincReviewState;
  /** P4: assigned when no curated LOINC code exists (never LOINC-shaped). */
  localCode?: string;
  /** P4: why this lab has a standard code, a local code, or neither. */
  codingProvenance?: string;
  /** P4: the report itself marked this row critical / panic. */
  labMarkedCritical?: boolean;
  original: { test: string; value: number; unit?: string; refMin?: number; refMax?: number };
  referenceRangeSource: "lab_provided" | "not_provided";
  normalization: {
    version: string;
    aliasMatched: boolean;
    unitConverted: boolean;
    conversion?: string;
    /** Ingest conversion factor persisted for repeat corrections. */
    conversionFactor?: number;
    /**
     * `curated_table` (pre-T4.2 coding) and `candidate_alias_map` (pre-P4)
     * are retired values, kept only so rows written before the table-driven
     * mapper still validate on read/update. New writes are `curated_v1` or
     * `none`.
     */
    loincMapping: "curated_v1" | "none" | "curated_table" | "candidate_alias_map";
    /** T4.3: how the name mapped. Absent on rows written before the field. */
    mappingMethod?: "exact_alias" | "context" | "none";
  };
}

const LabResultSchema = new Schema<ILabResult>(
  {
    lastCorrectionId: { type: Schema.Types.ObjectId, select: false },
    pipeline: { type: extractionPipelineSchema, immutable: true },
    userId: { type: String, required: true, index: true },
    /** F01: denormalized from the parent report at ingest (subject filter without a join). */
    profileId: { type: Schema.Types.ObjectId, ref: "Profile", default: null, index: true },
    /** F12: FHIR import source identity (res:<id> or computed key); absent for local reports. */
    fhirSourceIdentity: { type: String, index: true },
    /** F12: source revision (meta.versionId) for identity dedupe across imports. */
    fhirSourceRevision: { type: String },
    reportId: { type: Schema.Types.ObjectId, ref: "Report", required: true, index: true },
    test: { type: String, required: true },
    canonicalName: { type: String, required: true, index: true },
    value: { type: Number, required: true },
    unit: String,
    ucumUnit: String,
    canonicalValue: { type: Number, required: false },
    refMin: Number,
    refMax: Number,
    refText: String,
    refBands: [
      {
        label: String,
        text: String,
        min: Number,
        max: Number,
      },
    ],
    bandLabel: String,
    flagAsPrinted: { type: String, enum: ["normal", "high", "low"], required: false },
    flagDiscrepancy: Boolean,
    flag: { type: String, enum: ["normal", "high", "low", "unknown"], required: true, index: true },
    valueGrounded: { type: Boolean, required: false },
    confidence: { type: String, enum: ["text", "ocr", "corrected"] },
    unitConflict: { type: Boolean, default: false },
    /** Born-digital source location (pdf.js items); absent when not locatable. */
    sourceSpan: {
      page: Number,
      x: Number,
      y: Number,
      w: Number,
      h: Number,
      quote: String,
      _id: false,
    },
    date: { type: Date, required: true, default: Date.now, index: true },
    source: { type: String, required: true, default: "ocr" },
    sourceLab: String,
    sourceCountry: String,
    loinc: String,
    loincReview: {
      type: String,
      // `clinician_reviewed` is the legacy spelling of `clinically_reviewed`; it
      // is kept only so rows written before T4.2 still validate on update.
      enum: [
        "provisional_unreviewed",
        "double_checked",
        "clinically_reviewed",
        "clinician_reviewed",
      ],
      required: false,
    },
    localCode: String,
    codingProvenance: String,
    labMarkedCritical: Boolean,
    original: {
      test: { type: String, required: true },
      value: { type: Number, required: true },
      unit: String,
      refMin: Number,
      refMax: Number,
    },
    referenceRangeSource: {
      type: String,
      enum: ["lab_provided", "not_provided"],
      required: true,
    },
    normalization: {
      version: { type: String, required: true },
      aliasMatched: { type: Boolean, required: true },
      unitConverted: { type: Boolean, required: true },
      conversion: String,
      conversionFactor: Number,
      loincMapping: {
        type: String,
        // `curated_table` and `candidate_alias_map` are retired values; rows
        // written before the table-driven mapper must still validate.
        enum: ["curated_v1", "none", "curated_table", "candidate_alias_map"],
        required: true,
      },
      mappingMethod: {
        type: String,
        // Absent on rows written before T4.3; outputs report those as legacy.
        enum: ["exact_alias", "context", "none"],
        required: false,
      },
    },
  },
  // optimisticConcurrency: concurrent corrections to the same row resolve
  // as one 200 + one retryable 409 (VersionError) instead of silent
  // last-writer-wins with a stale history `before` (F-SU-30).
  { timestamps: true, optimisticConcurrency: true },
);

LabResultSchema.index({ userId: 1, canonicalName: 1, date: -1 });
// The trends and dashboard queries sort one user's rows by date; without this
// the sort cannot use the index above (canonicalName sits in between).
LabResultSchema.index({ userId: 1, date: -1 });
// Dashboard abnormal counts + latest-abnormal list filter by flag then sort
// by date; the flag-leading index keeps both off the full tenant row set.
LabResultSchema.index({ userId: 1, flag: 1, date: -1 });
LabResultSchema.index({ reportId: 1, canonicalName: 1 });
// F-SU-182: labs cursor pages sort (date desc, _id desc) and the
// trends-view streaming scan sorts (date, createdAt, _id) desc —
// this index makes both-sorts index-ordered (keys examined ~=
// returned instead of the whole tenant history per page).
LabResultSchema.index({ userId: 1, date: -1, _id: -1 });
// F-SU-182 review fix: the trends-view scan sorts (date, createdAt,
// _id) — this index covers that full ordering so the scan streams
// index-ordered instead of blocking-sorting the tenant history.
LabResultSchema.index({ userId: 1, date: -1, createdAt: -1, _id: -1 });
// F-SU-182: health-task derivation scans (uncertain/critical labs) —
// partial indexes keep only the rare rows these queries match, so
// derive-on-read examines ~returned rows instead of the tenant's
// whole lab history. Sort (date desc, _id desc) is index-ordered.
LabResultSchema.index(
  { userId: 1, valueGrounded: 1, date: -1, _id: -1 },
  { partialFilterExpression: { valueGrounded: false }, name: "userUncertainLabs" },
);
LabResultSchema.index(
  { userId: 1, labMarkedCritical: 1, date: -1, _id: -1 },
  { partialFilterExpression: { labMarkedCritical: true }, name: "userCriticalLabs" },
);

const LabResult =
  (mongoose.models.LabResult as mongoose.Model<ILabResult> | undefined) ||
  mongoose.model<ILabResult>("LabResult", LabResultSchema);
export default LabResult;
