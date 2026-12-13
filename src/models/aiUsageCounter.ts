import mongoose, { Schema } from "mongoose";

/** Per-user monthly AI call counter (Goal 6/7 cost cap). */
export interface IAiUsageCounter {
  userId: string;
  month: string; // YYYY-MM (UTC)
  calls: number;
  updatedAt: Date;
}

const AiUsageCounterSchema = new Schema<IAiUsageCounter>(
  {
    userId: { type: String, required: true },
    month: { type: String, required: true },
    calls: { type: Number, default: 0 },
  },
  { timestamps: true },
);

AiUsageCounterSchema.index({ userId: 1, month: 1 }, { unique: true, name: "userMonth" });
// Monthly counters are worthless after the month rolls: expire stale rows.
AiUsageCounterSchema.index(
  { updatedAt: 1 },
  { expireAfterSeconds: 90 * 24 * 3600, name: "counterTtl" },
);

export default mongoose.models.AiUsageCounter ||
  mongoose.model<IAiUsageCounter>("AiUsageCounter", AiUsageCounterSchema);
