import mongoose, { Schema } from "mongoose";

export interface IVaultShare {
  reportId: mongoose.Types.ObjectId;
  ownerId: string;
  sharedWithEmail?: string;
  tokenHash: string;
  role: "viewer";
  expiresAt: Date;
  revokedAt?: Date | null;
  pinHash?: string;
  pinKind?: "pin6" | "birth_year";
  failedAttempts?: number;
  lockedUntil?: Date | null;
  maxViews?: number | null;
  viewCount?: number;
  watermarkLabel?: string;
  /** S02: selected lab rows only (empty/absent = whole report). */
  labIds?: mongoose.Types.ObjectId[];
  /** S02: "live" follows corrections; "pinned" pauses when the report's lab set changes. */
  revisionPolicy?: "live" | "pinned";
  pinnedLabsVersion?: number;
  createdAt: Date;
  updatedAt: Date;
}

const VaultShareSchema = new Schema<IVaultShare>(
  {
    reportId: { type: Schema.Types.ObjectId, ref: "Report", required: true, index: true },
    ownerId: { type: String, required: true, index: true },
    sharedWithEmail: { type: String, trim: true, lowercase: true },
    tokenHash: { type: String, required: true, unique: true, index: true },
    role: { type: String, enum: ["viewer"], default: "viewer" },
    expiresAt: { type: Date, required: true },
    revokedAt: { type: Date, default: null },
    pinHash: { type: String },
    pinKind: { type: String, enum: ["pin6", "birth_year"] },
    failedAttempts: { type: Number, default: 0, min: 0 },
    lockedUntil: { type: Date, default: null },
    maxViews: { type: Number, default: null, min: 1 },
    viewCount: { type: Number, default: 0, min: 0 },
    watermarkLabel: { type: String, trim: true, maxlength: 80 },
    labIds: [{ type: Schema.Types.ObjectId, ref: "LabResult" }],
    revisionPolicy: { type: String, enum: ["live", "pinned"], default: "live" },
    pinnedLabsVersion: { type: Number },
  },
  { timestamps: true },
);

VaultShareSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

const VaultShare: mongoose.Model<IVaultShare> =
  (mongoose.models.VaultShare as mongoose.Model<IVaultShare> | undefined) ||
  mongoose.model<IVaultShare>("VaultShare", VaultShareSchema);

export default VaultShare;
