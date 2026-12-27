import mongoose, { Schema } from "mongoose";

/**
 * T2.3 — Per-tenant wrapped DEK storage for application-level envelope encryption.
 * Plaintext DEKs are never persisted here; only KMS-wrapped key material is stored.
 * Rotation inserts a new active `dekVersion` and retires prior versions in place
 * so historical ciphertexts remain readable until lazily re-encrypted.
 * Crypto-shredding deletes all entries for a `tenantId`.
 */
export const KEY_RING_STATUSES = ["active", "retired"] as const;
export type KeyRingStatus = (typeof KEY_RING_STATUSES)[number];

export interface IKeyRing {
  tenantId: string;
  dekVersion: number;
  kekId: string;
  wrappedDek: string;
  algorithm: "aes-256-gcm";
  status: KeyRingStatus;
  rotatedAt?: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const KeyRingSchema = new Schema<IKeyRing>(
  {
    tenantId: { type: String, required: true, index: true },
    dekVersion: { type: Number, required: true, min: 1 },
    kekId: { type: String, required: true, maxlength: 256 },
    wrappedDek: { type: String, required: true, maxlength: 4096 },
    algorithm: {
      type: String,
      enum: ["aes-256-gcm"],
      required: true,
      default: "aes-256-gcm",
    },
    status: {
      type: String,
      enum: KEY_RING_STATUSES,
      required: true,
      default: "active",
    },
    rotatedAt: { type: Date, default: null },
  },
  { timestamps: true, collection: "keyrings" },
);

KeyRingSchema.index({ tenantId: 1, dekVersion: 1 }, { unique: true });
KeyRingSchema.index({ tenantId: 1, status: 1, dekVersion: -1 });

export default mongoose.models.KeyRing || mongoose.model<IKeyRing>("KeyRing", KeyRingSchema);
