import mongoose, { Schema } from "mongoose";

/**
 * Append-only LLM token/cost ledger (T5.8): one row per model invocation
 * that reported token usage. Powers cost-per-report / cost-per-job
 * rollups (src/lib/llm-usage.ts). Rows carry NO content — tokens and
 * model/task metadata only, matching the tracing posture in
 * llm-observability.ts. Purged on account erasure; deleted with their
 * report by the retention sweep. Excluded from DPDP export alongside
 * the AI usage counters (operator accounting, not user content).
 */
export interface ILlmUsageRecord {
  task: string;
  model: string;
  promptVersion: string;
  inputTokens: number | null;
  outputTokens: number | null;
  /** Microdollars at recorded rates; null when the model has no configured rate. */
  costUsdMicro: number | null;
  userId: string | null;
  reportId: string | null;
  jobId: string | null;
  createdAt: Date;
}

const LlmUsageRecordSchema = new Schema<ILlmUsageRecord>(
  {
    task: { type: String, required: true },
    model: { type: String, required: true },
    promptVersion: { type: String, default: "" },
    inputTokens: { type: Number, default: null },
    outputTokens: { type: Number, default: null },
    costUsdMicro: { type: Number, default: null },
    userId: { type: String, default: null },
    reportId: { type: String, default: null },
    jobId: { type: String, default: null },
  },
  { timestamps: true },
);

LlmUsageRecordSchema.index({ reportId: 1, createdAt: 1 }, { name: "reportTime" });
LlmUsageRecordSchema.index({ userId: 1, createdAt: 1 }, { name: "userTime" });
LlmUsageRecordSchema.index({ jobId: 1, createdAt: 1 }, { name: "jobTime" });

export default mongoose.models.LlmUsageRecord ||
  mongoose.model<ILlmUsageRecord>("LlmUsageRecord", LlmUsageRecordSchema);
