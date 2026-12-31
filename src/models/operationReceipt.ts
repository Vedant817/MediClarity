import mongoose, { Schema } from "mongoose";

/**
 * B04 scoped operation receipts: durable, tenant-scoped idempotency
 * records for side-effecting operations (reminder sends today;
 * corrections carry their own operationKey on LabCorrection).
 * Claim-before-effect + complete-after-effect makes a crash between
 * the two safe to retry: the retry sees the receipt instead of
 * repeating the effect. Fingerprint binds the key to one payload.
 */
const OperationReceiptSchema = new Schema(
  {
    userId: { type: String, required: true, index: true },
    scope: { type: String, required: true },
    operationKey: { type: String, required: true },
    fingerprint: { type: String, required: true },
    state: {
      type: String,
      enum: ["claimed", "completed", "failed"],
      default: "claimed",
      index: true,
    },
    leaseExpiresAt: { type: Date, required: true },
    resultRef: { type: String, trim: true, maxlength: 200 },
  },
  { timestamps: true },
);

OperationReceiptSchema.index(
  { userId: 1, scope: 1, operationKey: 1 },
  { unique: true, name: "operationKeyUnique" },
);

export type IOperationReceipt = InstanceType<typeof mongoose.Model>;
const OperationReceipt =
  mongoose.models.OperationReceipt || mongoose.model("OperationReceipt", OperationReceiptSchema);

export default OperationReceipt;
