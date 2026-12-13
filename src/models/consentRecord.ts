import mongoose, { Schema } from "mongoose";

/**
 * DPDP consent ledger (Goal 6/7): one immutable row per capture/withdrawal
 * action. Current state = latest row per (userId, kind). Rows are never
 * updated in place except stamping withdrawnAt on withdrawal capture via a
 * NEW row (granted=false), so history stays append-only and auditable.
 */
export const CONSENT_KINDS = [
  "essential_processing",
  "ai_processing",
  "analytics",
  "marketing_email",
] as const;
export type ConsentKind = (typeof CONSENT_KINDS)[number];

export const CONSENT_SOURCES = ["signup", "settings", "api"] as const;
export type ConsentSource = (typeof CONSENT_SOURCES)[number];

export interface IConsentRecord {
  userId: string;
  kind: ConsentKind;
  /** Policy version text shown to the user at capture time. */
  version: string;
  granted: boolean;
  source: ConsentSource;
  ipHash?: string;
  userAgent?: string;
  capturedAt: Date;
}

const ConsentRecordSchema = new Schema<IConsentRecord>(
  {
    userId: { type: String, required: true, index: true },
    kind: { type: String, enum: CONSENT_KINDS, required: true },
    version: { type: String, required: true, maxlength: 40 },
    granted: { type: Boolean, required: true },
    source: { type: String, enum: CONSENT_SOURCES, required: true },
    ipHash: String,
    userAgent: { type: String, maxlength: 512 },
    capturedAt: { type: Date, default: Date.now, index: true },
  },
  { timestamps: false },
);

ConsentRecordSchema.index({ userId: 1, kind: 1, capturedAt: -1 });

export default mongoose.models.ConsentRecord ||
  mongoose.model<IConsentRecord>("ConsentRecord", ConsentRecordSchema);
