import mongoose, { Schema } from "mongoose";

export const ORG_KINDS = ["personal", "family", "lab", "clinic"] as const;
export type OrgKind = (typeof ORG_KINDS)[number];

export const ORG_REGIONS = ["IN", "EU", "US"] as const;
export type OrgRegion = (typeof ORG_REGIONS)[number];

export const ORG_PLANS = ["free", "pro", "pro_family", "lab"] as const;
export type OrgPlan = (typeof ORG_PLANS)[number];

export interface IOrganizationSettings {
  selfHostedOnly?: boolean;
}

export interface IOrganization {
  _id: mongoose.Types.ObjectId;
  kind: OrgKind;
  name: string;
  region: OrgRegion;
  ownerUserId: string;
  plan: OrgPlan;
  /**
   * Populated only on personal organizations (`=== ownerUserId`) so the unique
   * sparse index guarantees idempotent personal-org creation and backfill.
   */
  personalForUserId?: string;
  settings?: IOrganizationSettings;
  createdAt: Date;
  updatedAt: Date;
}

const OrganizationSchema = new Schema<IOrganization>(
  {
    kind: { type: String, enum: ORG_KINDS, required: true, index: true },
    name: { type: String, required: true, trim: true, minlength: 1, maxlength: 120 },
    region: { type: String, enum: ORG_REGIONS, required: true, default: "IN" },
    ownerUserId: { type: String, required: true, trim: true, index: true },
    plan: { type: String, enum: ORG_PLANS, required: true, default: "free" },
    personalForUserId: { type: String, trim: true },
    settings: {
      selfHostedOnly: { type: Boolean, default: false },
    },
  },
  { timestamps: true },
);

OrganizationSchema.index({ personalForUserId: 1 }, { unique: true, sparse: true });
OrganizationSchema.index({ ownerUserId: 1, kind: 1 });

const Organization: mongoose.Model<IOrganization> =
  (mongoose.models.Organization as mongoose.Model<IOrganization> | undefined) ||
  mongoose.model<IOrganization>("Organization", OrganizationSchema);

export default Organization;
