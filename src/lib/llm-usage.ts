// LLM token + cost accounting (T5.8): every model invocation that
// reports usage_metadata is ledgered (tokens exact from the provider;
// cost computed at record time from LLM_COST_RATES_JSON). Recording is
// fail-soft — accounting must never break or slow the clinical path
// (fire-and-forget from the trace wrapper, errors swallowed + logged).
//
// Attribution flows through AsyncLocalStorage: ingest/lab-job handlers
// call setLlmUsageContext({userId, reportId|jobId}) before their LLM
// work; the trace wrapper stamps rows from the ambient context.
// Chat/triage calls outside those scopes record userId=null rows that
// still count into global totals.
//
// Rates are deliberately env-configured, never hardcoded: provider
// prices change and a stale constant would fabricate precision.
// Unpriced models record costUsdMicro=null (rollups surface unpriced
// counts instead of silently treating them as free).
import { AsyncLocalStorage } from "node:async_hooks";
import connectDB from "./db.ts";
import { serverEnv } from "./env.ts";
import { logger } from "./logger.ts";
// Relative import: this module is unit-tested under bare node (no @/
// alias resolver), matching llm-observability.ts's relative style.
import LlmUsageRecord from "../models/llmUsage.ts";

export type LlmUsageContext = {
  userId?: string | null;
  reportId?: string | null;
  jobId?: string | null;
};

const usageContext = new AsyncLocalStorage<LlmUsageContext>();

/** Merge attribution into the current async context (call once per handler). */
export function setLlmUsageContext(ctx: LlmUsageContext): void {
  usageContext.enterWith({ ...usageContext.getStore(), ...ctx });
}

export function getLlmUsageContext(): LlmUsageContext | undefined {
  return usageContext.getStore();
}

export type TokenUsage = { inputTokens: number | null; outputTokens: number | null };

/** Token counts from any LangChain-style response (Groq/gateway both
 * normalize into usage_metadata). Mirrors llmUsageAttributes' reads;
 * kept local so this ledger module does not cycle with observability. */
export function extractTokenUsage(response: unknown): TokenUsage {
  const usage = (
    response as { usage_metadata?: { input_tokens?: unknown; output_tokens?: unknown } }
  )?.usage_metadata;
  const clean = (v: unknown): number | null =>
    typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.round(v) : null;
  return { inputTokens: clean(usage?.input_tokens), outputTokens: clean(usage?.output_tokens) };
}

export type ModelRates = { inputPerMTokUsd: number; outputPerMTokUsd: number };
export type CostRates = ReadonlyMap<string, ModelRates>;

/** Parse LLM_COST_RATES_JSON: {"<model>": {"inputPerMTokUsd": n, "outputPerMTokUsd": n}}.
 * Any malformed input yields an empty map (all costs null) — never throws. */
export function parseCostRates(raw: string | undefined): CostRates {
  const map = new Map<string, ModelRates>();
  if (!raw?.trim()) return map;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return map;
    for (const [model, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (!value || typeof value !== "object") continue;
      const { inputPerMTokUsd, outputPerMTokUsd } = value as Record<string, unknown>;
      if (
        typeof inputPerMTokUsd === "number" &&
        Number.isFinite(inputPerMTokUsd) &&
        inputPerMTokUsd >= 0 &&
        typeof outputPerMTokUsd === "number" &&
        Number.isFinite(outputPerMTokUsd) &&
        outputPerMTokUsd >= 0
      ) {
        map.set(model, { inputPerMTokUsd, outputPerMTokUsd });
      }
    }
  } catch {
    return new Map();
  }
  return map;
}

let cachedRates: CostRates | null = null;
function costRates(): CostRates {
  cachedRates ??= parseCostRates(serverEnv.LLM_COST_RATES_JSON);
  return cachedRates;
}

/**
 * Microdollars for one call, or null when the model has no configured
 * rate (unknown cost is reported as unknown, never as zero).
 * µ$ = tokens × ($/1M tokens) exactly, so no scaling constants hide here.
 */
export function computeCostUsdMicro(
  model: string,
  usage: TokenUsage,
  rates: CostRates = costRates(),
): number | null {
  const rate = rates.get(model);
  if (!rate) return null;
  const input = usage.inputTokens ?? 0;
  const output = usage.outputTokens ?? 0;
  return Math.round(input * rate.inputPerMTokUsd + output * rate.outputPerMTokUsd);
}

export type LlmUsageMeta = { task: string; model: string; promptVersion: string };

/**
 * Ledger one invocation. Returns false (and writes nothing) when the
 * response carried no usage (fixtures, providers that omit it) or the
 * write failed — callers fire-and-forget this.
 */
export async function recordLlmUsage(meta: LlmUsageMeta, response: unknown): Promise<boolean> {
  const usage = extractTokenUsage(response);
  if (usage.inputTokens === null && usage.outputTokens === null) return false;
  try {
    const ctx = usageContext.getStore();
    await connectDB();
    await LlmUsageRecord.create({
      task: meta.task,
      model: meta.model,
      promptVersion: meta.promptVersion,
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      costUsdMicro: computeCostUsdMicro(meta.model, usage),
      userId: ctx?.userId ?? null,
      reportId: ctx?.reportId ?? null,
      jobId: ctx?.jobId ?? null,
    });
    return true;
  } catch (error) {
    logger.warn({ err: error }, "LLM usage accounting failed (non-fatal)");
    return false;
  }
}

export type UsageTotals = {
  records: number;
  inputTokens: number;
  outputTokens: number;
  /** Null when any record in scope is unpriced (unknown != free). */
  costUsdMicro: number | null;
  unpricedRecords: number;
};

function toTotals(
  rows: Array<{
    inputTokens: number | null;
    outputTokens: number | null;
    costUsdMicro: number | null;
  }>,
): UsageTotals {
  let inputTokens = 0;
  let outputTokens = 0;
  let costUsdMicro = 0;
  let unpricedRecords = 0;
  for (const row of rows) {
    inputTokens += row.inputTokens ?? 0;
    outputTokens += row.outputTokens ?? 0;
    if (row.costUsdMicro === null) unpricedRecords += 1;
    else costUsdMicro += row.costUsdMicro;
  }
  return {
    records: rows.length,
    inputTokens,
    outputTokens,
    costUsdMicro: rows.length > 0 && unpricedRecords === 0 ? costUsdMicro : null,
    unpricedRecords,
  };
}

/** Cost-per-report rollup (T5.8): every LLM call the ingest pipeline made. */
export async function getCostForReport(reportId: string): Promise<UsageTotals> {
  await connectDB();
  const rows = await LlmUsageRecord.find({ reportId })
    .select({ inputTokens: 1, outputTokens: 1, costUsdMicro: 1 })
    .lean();
  return toTotals(rows);
}

/** Cost-per-job rollup for Lab API async jobs. */
export async function getCostForJob(jobId: string): Promise<UsageTotals> {
  await connectDB();
  const rows = await LlmUsageRecord.find({ jobId })
    .select({ inputTokens: 1, outputTokens: 1, costUsdMicro: 1 })
    .lean();
  return toTotals(rows);
}

/** Global totals since a date (admin overview) computed via DB-side $group (O(1) memory). */
export async function getUsageTotalsSince(since: Date): Promise<UsageTotals> {
  await connectDB();
  const [agg] = await LlmUsageRecord.aggregate<{
    records: number;
    inputTokens: number;
    outputTokens: number;
    costUsdMicro: number;
    unpricedRecords: number;
  }>([
    { $match: { createdAt: { $gte: since } } },
    {
      $group: {
        _id: null,
        records: { $sum: 1 },
        inputTokens: { $sum: { $ifNull: ["$inputTokens", 0] } },
        outputTokens: { $sum: { $ifNull: ["$outputTokens", 0] } },
        costUsdMicro: { $sum: { $ifNull: ["$costUsdMicro", 0] } },
        unpricedRecords: {
          $sum: {
            $cond: [{ $eq: [{ $ifNull: ["$costUsdMicro", null] }, null] }, 1, 0],
          },
        },
      },
    },
  ]);
  if (!agg) {
    return { records: 0, inputTokens: 0, outputTokens: 0, costUsdMicro: null, unpricedRecords: 0 };
  }
  return {
    records: agg.records,
    inputTokens: agg.inputTokens,
    outputTokens: agg.outputTokens,
    costUsdMicro: agg.records > 0 && agg.unpricedRecords === 0 ? agg.costUsdMicro : null,
    unpricedRecords: agg.unpricedRecords,
  };
}
