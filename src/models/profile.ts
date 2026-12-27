import mongoose, { Schema } from "mongoose";

export const PROFILE_RELATIONS = ["self", "child", "parent", "spouse", "other"] as const;
export type ProfileRelation = (typeof PROFILE_RELATIONS)[number];

export const PROFILE_SEX_VALUES = ["female", "male", "other", "prefer_not_to_say"] as const;
export type ProfileSex = (typeof PROFILE_SEX_VALUES)[number];

export const PROFILE_DOB_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/**
 * T6.7 — Family profile scoped to an Organization (`orgId`) and managing user (`ownerUserId`).
 *
 * Sensitivity / T2.4 encryption note:
 * - `displayName`, `dob`, and `sex` are PII/PHI and scheduled to be envelope-encrypted
 *   at the repository layer in T2.4 (ADR-0034). When T2.4 wires encryption for `Profile`,
 *   relax the `dob`/`sex` plaintext schema checks for `v1.*` ciphertexts.
 * - `isMinor` and `parentalConsentConfirmedAt` capture DPDP Act Section 9 minor and
 *   verifiable-parental-consent tracking (P11).
 */
export interface IProfile {
  _id: mongoose.Types.ObjectId;
  orgId: mongoose.Types.ObjectId;
  ownerUserId: string;
  /** PII/PHI: scheduled for T2.4 envelope encryption via repository layer. */
  displayName: string;
  /** PII/PHI (date-only YYYY-MM-DD): scheduled for T2.4 envelope encryption. */
  dob?: string;
  /** PII/PHI: scheduled for T2.4 envelope encryption. */
  sex?: ProfileSex;
  relation: ProfileRelation;
  /** DPDP minor flag (`true` when under 18 / guardian-managed). */
  isMinor: boolean;
  /** DPDP verifiable parental consent confirmation timestamp (non-null => verified). */
  parentalConsentConfirmedAt?: Date | null;
  /** Timestamp when the account holder confirmed authority to manage this person's records. */
  authorityConfirmedAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

function isValidDateOnly(value: string | undefined): boolean {
  if (value === undefined) return true;
  if (!PROFILE_DOB_PATTERN.test(value)) return false;
  const [yearStr, monthStr, dayStr] = value.split("-");
  const year = Number(yearStr);
  const month = Number(monthStr);
  const day = Number(dayStr);
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
  );
}

const CIPHERTEXT_PREFIX = "v1.";

function isEncryptedEnvelope(value: string): boolean {
  return value.startsWith(CIPHERTEXT_PREFIX) && value.split(".").length === 6;
}

const ProfileSchema = new Schema<IProfile>(
  {
    orgId: { type: Schema.Types.ObjectId, ref: "Organization", required: true, index: true },
    ownerUserId: { type: String, required: true, trim: true, index: true },
    // PII/PHI — envelope encryption wired via repository layer in T2.4;
    // length ceiling accommodates base64url AES-GCM envelopes when encrypted.
    displayName: {
      type: String,
      required: true,
      trim: true,
      minlength: 1,
      validate: {
        validator: (value: string) => isEncryptedEnvelope(value) || value.length <= 120,
        message: "displayName must be at most 120 characters",
      },
    },
    // PII/PHI — date-only YYYY-MM-DD (or v1.* ciphertext when encrypted).
    dob: {
      type: String,
      trim: true,
      validate: {
        validator: (value: string) => isEncryptedEnvelope(value) || isValidDateOnly(value),
        message: "dob must be a valid YYYY-MM-DD date",
      },
    },
    // PII/PHI — enum value (or v1.* ciphertext when encrypted).
    sex: {
      type: String,
      validate: {
        validator: (value: string) =>
          isEncryptedEnvelope(value) || (PROFILE_SEX_VALUES as readonly string[]).includes(value),
        message: "sex must be a supported value",
      },
    },
    relation: { type: String, enum: PROFILE_RELATIONS, required: true, default: "self" },
    isMinor: { type: Boolean, required: true, default: false },
    parentalConsentConfirmedAt: { type: Date, default: null },
    authorityConfirmedAt: { type: Date, required: true, default: Date.now },
  },
  { timestamps: true },
);

ProfileSchema.index({ orgId: 1, ownerUserId: 1 });

const Profile: mongoose.Model<IProfile> =
  (mongoose.models.Profile as mongoose.Model<IProfile> | undefined) ||
  mongoose.model<IProfile>("Profile", ProfileSchema);

export default Profile;
