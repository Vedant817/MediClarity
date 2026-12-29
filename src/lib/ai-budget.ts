// Per-user AI cost cap (Goal 6/7): a monthly counter of provider LLM calls
// per user, consumed atomically before the call. Exceeding the cap fails
// closed with a coded error the routes map to a human 429. The cap is
// env-tunable (AI_MONTHLY_CALL_CAP_PER_USER, default 500 calls/month).
import connectDB from "./db.ts";
import AiUsageCounter from "@/models/aiUsageCounter";
import { serverEnv } from "./env.ts";
import { logger } from "./logger.ts";
import { consentWithdrawn } from "./consent.ts";

export class AiConsentWithdrawnError extends Error {
  readonly code = "AI_CONSENT_WITHDRAWN";
  constructor() {
    super("AI processing consent has been withdrawn");
    this.name = "AiConsentWithdrawnError";
  }
}

export class AiBudgetExceededError extends Error {
  readonly code = "AI_BUDGET_EXCEEDED";
  constructor(userId: string) {
    super(`Monthly AI budget exceeded for user`);
    this.name = "AiBudgetExceededError";
    void userId;
  }
}

function monthlyCap(): number {
  const raw = Number(serverEnv.AI_MONTHLY_CALL_CAP_PER_USER ?? "");
  return Number.isFinite(raw) && raw > 0 ? Math.trunc(raw) : 500;
}

export async function consumeAiBudget(
  userId: string,
  units = 1,
  options: { skipConsentCheck?: boolean } = {},
): Promise<{ month: string }> {
  if (!Number.isInteger(units) || units <= 0) {
    throw new Error("consumeAiBudget units must be a positive integer");
  }
  await connectDB();
  // DPDP consent enforcement (Clinical goal6): withdrawing ai_processing
  // consent stops ALL provider LLM calls for this user (every gated route
  // consumes budget before calling the provider).
  if (!options.skipConsentCheck && (await consentWithdrawn(userId, "ai_processing"))) {
    throw new AiConsentWithdrawnError();
  }
  const cap = monthlyCap();
  if (units > cap) {
    logger.warn({ units, cap }, "AI budget exceeded; refusing oversized call");
    throw new AiBudgetExceededError(userId);
  }
  const month = new Date().toISOString().slice(0, 7);
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const updated = await AiUsageCounter.findOneAndUpdate(
        { userId, month, calls: { $lte: cap - units } },
        { $inc: { calls: units } },
        { upsert: true, new: true, setDefaultsOnInsert: true },
      ).lean();
      if (updated) return { month };
      // Existing counter is already over the cap: fail closed.
      logger.warn({ month, units, cap }, "AI budget exceeded; refusing provider call");
      throw new AiBudgetExceededError(userId);
    } catch (err) {
      if (err instanceof AiBudgetExceededError) throw err;
      // E11000: a concurrent first-consume created the row (or the row
      // exists over cap and the upsert collided). Re-check once.
      if ((err as { code?: number })?.code === 11000 && attempt === 0) {
        const existing = await AiUsageCounter.findOne({ userId, month })
          .select({ calls: 1 })
          .lean();
        if (existing && existing.calls + units > cap) {
          throw new AiBudgetExceededError(userId);
        }
        continue;
      }
      throw err;
    }
  }
  throw new AiBudgetExceededError(userId);
}

/**
 * Best-effort refund for pre-model or upstream provider failures so transient
 * 429/5xx/config errors do not permanently burn a user's monthly AI budget.
 */
export async function refundAiBudget(userId: string, units = 1, month?: string): Promise<void> {
  if (!Number.isInteger(units) || units <= 0) return;
  try {
    await connectDB();
    const targetMonth =
      month && /^\d{4}-\d{2}$/.test(month) ? month : new Date().toISOString().slice(0, 7);
    await AiUsageCounter.findOneAndUpdate(
      { userId, month: targetMonth, calls: { $gte: units } },
      { $inc: { calls: -units } },
    ).lean();
  } catch (err) {
    logger.warn(
      { errName: err instanceof Error ? err.name : "unknown", units },
      "AI budget refund failed",
    );
  }
}
