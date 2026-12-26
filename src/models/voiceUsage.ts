import mongoose, { Schema, type InferSchemaType, type Model } from "mongoose";

/** Per-user monthly voice usage and active session lease (T2.16). */
const VoiceUsageSchema = new Schema(
  {
    userId: { type: String, required: true },
    month: { type: String, required: true, match: /^\d{4}-\d{2}$/ },
    usedSeconds: { type: Number, required: true, min: 0, default: 0 },
    activeSessionId: { type: String, default: null },
    activeLeaseExpiresAt: { type: Date, default: null },
  },
  { timestamps: true },
);

VoiceUsageSchema.index({ userId: 1, month: 1 }, { unique: true, name: "userMonth" });
VoiceUsageSchema.index(
  { updatedAt: 1 },
  { expireAfterSeconds: 90 * 24 * 3600, name: "voiceUsageTtl" },
);

export type VoiceUsageRecord = InferSchemaType<typeof VoiceUsageSchema>;

const VoiceUsage =
  (mongoose.models.VoiceUsage as Model<VoiceUsageRecord> | undefined) ??
  mongoose.model<VoiceUsageRecord>("VoiceUsage", VoiceUsageSchema);

export default VoiceUsage;
