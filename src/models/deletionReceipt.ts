import mongoose, { Schema } from "mongoose";

/**
 * D05: durable closure receipt for account deletion. Written when the
 * deletion outcome is known (completed or partial), so the user (and
 * operators) hold a protected reference to exactly what finished,
 * what failed, and what remains pending — instead of a transient
 * response. Contains no PHI: counts and failure labels only.
 * TTL-reaped after 90 days.
 */
const DeletionReceiptSchema = new Schema(
  {
    userId: { type: String, required: true, index: true },
    status: { type: String, enum: ["completed", "partial"], required: true },
    failures: { type: [String], default: [] },
    storageFailures: { type: Number, default: 0 },
    clerkDeleted: { type: Boolean, default: false },
    deletedCounts: { type: Schema.Types.Mixed, default: {} },
    expiresAt: {
      type: Date,
      required: true,
      default: () => new Date(Date.now() + 90 * 86_400_000),
    },
  },
  { timestamps: true },
);

DeletionReceiptSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0, name: "receiptTtl" });

export type IDeletionReceipt = InstanceType<typeof mongoose.Model>;
const DeletionReceipt =
  mongoose.models.DeletionReceipt || mongoose.model("DeletionReceipt", DeletionReceiptSchema);

export default DeletionReceipt;
