import mongoose, { Schema } from "mongoose";
import { ORG_ROLES, type OrgRole } from "../lib/authz/policy.ts";

export { ORG_ROLES, type OrgRole };

export const MEMBERSHIP_STATUSES = ["active", "invited", "revoked"] as const;
export type MembershipStatus = (typeof MEMBERSHIP_STATUSES)[number];

export interface IMembership {
  _id: mongoose.Types.ObjectId;
  orgId: mongoose.Types.ObjectId;
  /** Present on active/revoked memberships; optional while an email invite is pending acceptance. */
  userId?: string;
  role: OrgRole;
  status: MembershipStatus;
  invitedEmail?: string;
  /** SHA-256 hex digest of the invite token. Raw invite tokens must never be persisted. */
  inviteTokenHash?: string;
  inviteExpiresAt?: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const MembershipSchema = new Schema<IMembership>(
  {
    orgId: { type: Schema.Types.ObjectId, ref: "Organization", required: true, index: true },
    userId: { type: String, trim: true, index: true },
    role: { type: String, enum: ORG_ROLES, required: true },
    status: {
      type: String,
      enum: MEMBERSHIP_STATUSES,
      required: true,
      default: "active",
      index: true,
    },
    invitedEmail: { type: String, trim: true, lowercase: true, maxlength: 320 },
    inviteTokenHash: { type: String, trim: true, match: /^[0-9a-f]{64}$/ },
    inviteExpiresAt: { type: Date, default: null },
  },
  { timestamps: true },
);

MembershipSchema.index(
  { orgId: 1, userId: 1 },
  {
    unique: true,
    partialFilterExpression: { userId: { $type: "string" } },
  },
);
MembershipSchema.index({ userId: 1, status: 1 });
MembershipSchema.index({ inviteTokenHash: 1 }, { unique: true, sparse: true });

const Membership: mongoose.Model<IMembership> =
  (mongoose.models.Membership as mongoose.Model<IMembership> | undefined) ||
  mongoose.model<IMembership>("Membership", MembershipSchema);

export default Membership;
