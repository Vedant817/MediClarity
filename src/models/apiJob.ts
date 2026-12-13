import mongoose, { Schema } from "mongoose";

/** Async Lab API jobs (Goal 7/7): created via POST /api/v1/jobs, processed
 * by the shared structure pipeline, optionally notified by signed webhook. */
export const API_JOB_STATUSES = ["queued", "processing", "completed", "failed"] as const;
export type ApiJobStatus = (typeof API_JOB_STATUSES)[number];

export interface IApiJob {
  apiKeyId: mongoose.Types.ObjectId;
  userId: string;
  sandbox: boolean;
  status: ApiJobStatus;
  documentUrl: string;
  sourceLab?: string;
  sourceCountry?: string;
  reportDate?: string;
  callbackUrl?: string;
  /** sha256 of the per-job webhook signing secret (plaintext returned once at creation). */
  callbackSecretHash?: string;
  idempotencyKey?: string;
  result?: Record<string, unknown>;
  errorCode?: string;
  errorMessage?: string;
  callbackAttempts: number;
  createdAt: Date;
  updatedAt: Date;
  completedAt?: Date;
}

const ApiJobSchema = new Schema<IApiJob>(
  {
    apiKeyId: { type: Schema.Types.ObjectId, ref: "ApiKey", required: true, index: true },
    userId: { type: String, required: true, index: true },
    sandbox: { type: Boolean, default: false },
    status: { type: String, enum: API_JOB_STATUSES, default: "queued", index: true },
    documentUrl: { type: String, required: true, maxlength: 2000 },
    sourceLab: { type: String, maxlength: 160 },
    sourceCountry: { type: String, maxlength: 80 },
    reportDate: String,
    callbackUrl: { type: String, maxlength: 2000 },
    callbackSecretHash: String,
    idempotencyKey: { type: String, maxlength: 128 },
    result: Schema.Types.Mixed,
    errorCode: String,
    errorMessage: String,
    callbackAttempts: { type: Number, default: 0 },
    completedAt: Date,
  },
  { timestamps: true },
);

ApiJobSchema.index(
  { apiKeyId: 1, idempotencyKey: 1 },
  { unique: true, sparse: true, name: "apiKeyIdempotency" },
);

export default mongoose.models.ApiJob || mongoose.model<IApiJob>("ApiJob", ApiJobSchema);
