import mongoose, { Schema } from "mongoose";

/**
 * T2.14 actions. The first five are the original share/visualize trail; the
 * rest are the security-relevant lifecycle events the chain must cover.
 * `login` comes from Clerk's own audit trail (Clerk hosts sign-in), so the
 * product records what it can see: access to resources and account changes.
 */
export const AUDIT_ACTIONS = [
  "view",
  "share",
  "download",
  "revoke",
  "visualize",
  "login",
  "upload",
  "ingest_complete",
  "export_fhir",
  "data_exported",
  "retention_purge",
  "report_delete",
  "account_deleted",
  "erasure_requested",
  "erasure_completed",
  "api_key_created",
  "api_key_revoked",
  "role_changed",
  "consent_granted",
  "consent_withdrawn",
  "admin_access",
  "subject_grant_created",
  "subject_grant_revoked",
  "subject_invitation_created",
  "subject_invitation_accepted",
  "subject_invitation_revoked",
  "subject_quarantine_assigned",
] as const;

export type AuditAction = (typeof AUDIT_ACTIONS)[number];

export interface IAuditLog {
  actorId?: string;
  action: AuditAction;
  resourceId: string;
  resourceType: string;
  ipHash?: string;
  userAgent?: string;
  metadata?: Record<string, unknown>;
  /** T2.14 chain fields; absent only on rows written before the chain. */
  scope?: string;
  seq?: number;
  prevHash?: string;
  hash?: string;
  createdAt: Date;
}

const AuditLogSchema = new Schema<IAuditLog>(
  {
    actorId: { type: String, index: true },
    action: { type: String, enum: AUDIT_ACTIONS, required: true, index: true },
    resourceId: { type: String, required: true, index: true },
    resourceType: { type: String, required: true, maxlength: 40 },
    ipHash: String,
    userAgent: { type: String, maxlength: 512 },
    metadata: { type: Schema.Types.Mixed, default: {} },
    // The hash chain (T2.14). `scope` is the tenant (the user for now).
    scope: { type: String, index: true },
    seq: Number,
    prevHash: String,
    hash: String,
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);

AuditLogSchema.index({ resourceId: 1, createdAt: -1 });
// Two writers can never hold the same position; the append retries on this.
AuditLogSchema.index(
  { scope: 1, seq: 1 },
  { unique: true, partialFilterExpression: { seq: { $exists: true } } },
);

export default mongoose.models.AuditLog || mongoose.model<IAuditLog>("AuditLog", AuditLogSchema);
