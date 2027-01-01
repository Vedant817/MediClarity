import mongoose, { Schema } from "mongoose";

/**
 * F01 subject invitation (Stage 4). A profile owner invites another
 * authenticated MediClarity user to read one subject's records.
 *
 * Delivery is a LOCAL SINK only in this slice: the single-use token
 * is returned exactly once, in the creation response, to the
 * inviting owner (like a share link mint). No email/SMS is sent and
 * no external communication happens — replacing the sink with a
 * real delivery channel is a separately approved step. Only the
 * SHA-256 hash of the token is stored; acceptance consumes the
 * invitation permanently and mints a SubjectGrant (read-only).
 */
export const SUBJECT_INVITATION_STATUSES = ["pending", "accepted", "revoked"] as const;
export type SubjectInvitationStatus = (typeof SUBJECT_INVITATION_STATUSES)[number];

const AuthorityEvidenceSchema = new Schema(
  {
    kind: {
      type: String,
      enum: ["self-attestation", "guardian-authority", "written-consent"],
      required: true,
    },
    reference: { type: String, trim: true, maxlength: 300 },
  },
  { _id: false },
);

const SubjectInvitationSchema = new Schema(
  {
    orgId: { type: Schema.Types.ObjectId, ref: "Organization", required: true, index: true },
    subjectProfileId: { type: Schema.Types.ObjectId, ref: "Profile", required: true, index: true },
    /** Account that owns the profile (the inviter). */
    subjectOwnerUserId: { type: String, required: true, trim: true, index: true },
    invitedBy: { type: String, required: true, trim: true },
    /** Optional label for who this was intended for; NOT a verified identity. */
    invitedEmail: { type: String, trim: true, lowercase: true, maxlength: 320 },
    tokenHash: { type: String, required: true, unique: true, match: /^[0-9a-f]{64}$/ },
    access: { type: String, enum: ["read"], required: true, default: "read" },
    status: {
      type: String,
      enum: [...SUBJECT_INVITATION_STATUSES],
      default: "pending",
      index: true,
    },
    authorityEvidence: { type: AuthorityEvidenceSchema, required: true },
    expiresAt: { type: Date, required: true },
    acceptedByUserId: { type: String, trim: true, default: null },
    acceptedAt: { type: Date, default: null },
    revokedAt: { type: Date, default: null },
  },
  { timestamps: true },
);

SubjectInvitationSchema.index({ subjectOwnerUserId: 1, status: 1, expiresAt: 1 });

export type ISubjectInvitation = InstanceType<typeof mongoose.Model>;
const SubjectInvitation =
  mongoose.models.SubjectInvitation || mongoose.model("SubjectInvitation", SubjectInvitationSchema);

export default SubjectInvitation;
