import mongoose, { Schema } from "mongoose";

/**
 * F01 subject access grant (Stage 4). An explicit, expiring,
 * revocable permission for one authenticated user (the grantee) to
 * READ one person's records (the subject profile) owned by another
 * account. Deny-by-default: no grant row, an expired grant, or a
 * revoked grant all resolve to "no access" in lib/subject.ts, with
 * one opaque error either way.
 *
 * Authority evidence is mandatory at creation: who claims the
 * authority to grant (the profile owner attesting, a guardian's
 * documented authority, or a written consent reference) is recorded
 * on the grant, never assumed. Grants are read-only in this slice —
 * `access` admits only "read"; write paths reject grantees even
 * with an active grant, and grantees cannot delegate further
 * (creation requires profile ownership).
 */
export const SUBJECT_GRANT_ACCESSES = ["read"] as const;
export type SubjectGrantAccess = (typeof SUBJECT_GRANT_ACCESSES)[number];

export const SUBJECT_GRANT_STATUSES = ["active", "revoked"] as const;
export type SubjectGrantStatus = (typeof SUBJECT_GRANT_STATUSES)[number];

export const AUTHORITY_EVIDENCE_KINDS = [
  "self-attestation",
  "guardian-authority",
  "written-consent",
] as const;
export type AuthorityEvidenceKind = (typeof AUTHORITY_EVIDENCE_KINDS)[number];

const AuthorityEvidenceSchema = new Schema(
  {
    kind: { type: String, enum: [...AUTHORITY_EVIDENCE_KINDS], required: true },
    /** Optional external reference (document id / note ref), never the document itself. */
    reference: { type: String, trim: true, maxlength: 300 },
  },
  { _id: false },
);

const SubjectGrantSchema = new Schema(
  {
    orgId: { type: Schema.Types.ObjectId, ref: "Organization", required: true, index: true },
    /** The person's profile this grant is about. */
    subjectProfileId: { type: Schema.Types.ObjectId, ref: "Profile", required: true, index: true },
    /** Account that owns the profile (the grantor side). */
    subjectOwnerUserId: { type: String, required: true, trim: true, index: true },
    /** Authenticated user receiving read access. */
    granteeUserId: { type: String, required: true, trim: true, index: true },
    grantedBy: { type: String, required: true, trim: true },
    access: { type: String, enum: [...SUBJECT_GRANT_ACCESSES], required: true, default: "read" },
    status: { type: String, enum: [...SUBJECT_GRANT_STATUSES], default: "active", index: true },
    authorityEvidence: { type: AuthorityEvidenceSchema, required: true },
    expiresAt: { type: Date, required: true },
    revokedAt: { type: Date, default: null },
  },
  { timestamps: true },
);

SubjectGrantSchema.index({ granteeUserId: 1, status: 1, expiresAt: 1 });
SubjectGrantSchema.index({ subjectProfileId: 1, granteeUserId: 1, status: 1 });

export type ISubjectGrant = InstanceType<typeof mongoose.Model>;
const SubjectGrant =
  mongoose.models.SubjectGrant || mongoose.model("SubjectGrant", SubjectGrantSchema);

export default SubjectGrant;
