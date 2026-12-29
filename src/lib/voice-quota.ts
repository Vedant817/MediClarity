// T2.16 — Voice cost & abuse caps.
//
// Enforces per-plan monthly minute quotas, a hard per-session duration cap,
// an idle timeout, and single-concurrent-session leases per user using
// optimistic atomic MongoDB updates (compatible with standalone MongoDB
// without multi-document transactions).

import connectDB from "./db.ts";
import VoiceUsage from "../models/voiceUsage.ts";
import type { BillingPlan } from "../models/subscription.ts";

/**
 * Proposed default per-plan monthly voice minute caps (T2.16).
 * Commercial caps may be adjusted alongside product pricing before GA.
 */
export const VOICE_MONTHLY_MINUTES_CAP: Record<BillingPlan, number> = {
  free: 5,
  pro: 30,
  lab: 60,
};

export const MAX_SESSION_SECONDS = 600; // 10 minutes
export const IDLE_TIMEOUT_SECONDS = 90;
export const MAX_CONCURRENT_SESSIONS = 1;

// Extra grace window on the active-session lease so usage reporting at session
// end is not raced, while crashed sessions auto-recover without manual cleanup.
const LEASE_GRACE_SECONDS = 60;

export class VoiceQuotaExceededError extends Error {
  readonly code = "VOICE_QUOTA_EXCEEDED";
  readonly capSeconds: number;
  readonly remainingSeconds: number;

  constructor(capSeconds: number, remainingSeconds = 0) {
    super("Monthly voice minute limit exceeded");
    this.name = "VoiceQuotaExceededError";
    this.capSeconds = capSeconds;
    this.remainingSeconds = remainingSeconds;
  }
}

export class VoiceSessionActiveError extends Error {
  readonly code = "VOICE_SESSION_ACTIVE";
  readonly activeSessionId: string;

  constructor(activeSessionId: string) {
    super("An active voice session is already in progress");
    this.name = "VoiceSessionActiveError";
    this.activeSessionId = activeSessionId;
  }
}

export function currentUtcMonth(now = new Date()): string {
  return now.toISOString().slice(0, 7);
}

export function monthlyVoiceCapSeconds(plan: BillingPlan): number {
  const minutes = VOICE_MONTHLY_MINUTES_CAP[plan] ?? VOICE_MONTHLY_MINUTES_CAP.free;
  return minutes * 60;
}

export function sanitizeDurationSeconds(durationSeconds: number): number {
  if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) return 0;
  return Math.min(MAX_SESSION_SECONDS, Math.round(durationSeconds));
}

export function isVoiceLeaseExpired(
  leaseExpiresAt: Date | null | undefined,
  now = new Date(),
): boolean {
  if (!leaseExpiresAt) return true;
  return leaseExpiresAt.getTime() <= now.getTime();
}

export function computeLeaseExpiresAt(maxSessionSeconds: number, now = new Date()): Date {
  const boundedSeconds = Math.max(1, Math.min(MAX_SESSION_SECONDS, Math.floor(maxSessionSeconds)));
  return new Date(now.getTime() + (boundedSeconds + LEASE_GRACE_SECONDS) * 1000);
}

export type VoiceAllowance = {
  plan: BillingPlan;
  capSeconds: number;
  capMinutes: number;
  usedSeconds: number;
  remainingSeconds: number;
  remainingMinutes: number;
  maxSessionSeconds: number;
  idleTimeoutSeconds: number;
};

export function computeVoiceSessionAllowance(
  plan: BillingPlan,
  usedSeconds: number,
): VoiceAllowance {
  const capSeconds = monthlyVoiceCapSeconds(plan);
  const safeUsed = Number.isFinite(usedSeconds) && usedSeconds > 0 ? Math.floor(usedSeconds) : 0;
  const remainingSeconds = Math.max(0, capSeconds - safeUsed);
  const remainingMinutes = Math.round((remainingSeconds / 60) * 100) / 100;
  const maxSessionSeconds = Math.min(MAX_SESSION_SECONDS, remainingSeconds);
  return {
    plan,
    capSeconds,
    capMinutes: VOICE_MONTHLY_MINUTES_CAP[plan] ?? VOICE_MONTHLY_MINUTES_CAP.free,
    usedSeconds: safeUsed,
    remainingSeconds,
    remainingMinutes,
    maxSessionSeconds,
    idleTimeoutSeconds: IDLE_TIMEOUT_SECONDS,
  };
}

export type VoiceSessionLease = VoiceAllowance & {
  userId: string;
  month: string;
  sessionId: string;
  leaseExpiresAt: Date;
};

function requireNonEmptyString(value: unknown, field: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new TypeError(`${field} must be a non-empty string`);
  }
  return value;
}

export async function getVoiceQuotaStatus(
  userId: string,
  plan: BillingPlan,
  now = new Date(),
): Promise<VoiceAllowance & { activeSessionId: string | null; activeLeaseExpiresAt: Date | null }> {
  await connectDB();
  const safeUserId = requireNonEmptyString(userId, "userId");
  const month = currentUtcMonth(now);
  const doc = await VoiceUsage.findOne({ userId: { $eq: safeUserId }, month: { $eq: month } })
    .select({ usedSeconds: 1, activeSessionId: 1, activeLeaseExpiresAt: 1 })
    .lean<{
      usedSeconds?: number;
      activeSessionId?: string | null;
      activeLeaseExpiresAt?: Date | null;
    }>();

  const allowance = computeVoiceSessionAllowance(plan, doc?.usedSeconds ?? 0);
  const activeLeaseValid =
    Boolean(doc?.activeSessionId) && !isVoiceLeaseExpired(doc?.activeLeaseExpiresAt, now);

  return {
    ...allowance,
    activeSessionId: activeLeaseValid ? (doc?.activeSessionId ?? null) : null,
    activeLeaseExpiresAt: activeLeaseValid ? (doc?.activeLeaseExpiresAt ?? null) : null,
  };
}

async function ensureMonthlyUsageRow(userId: string, month: string): Promise<void> {
  const safeUserId = requireNonEmptyString(userId, "userId");
  const safeMonth = requireNonEmptyString(month, "month");
  try {
    await VoiceUsage.updateOne(
      { userId: { $eq: safeUserId }, month: { $eq: safeMonth } },
      {
        $setOnInsert: {
          userId: safeUserId,
          month: safeMonth,
          usedSeconds: 0,
          activeSessionId: null,
          activeLeaseExpiresAt: null,
        },
      },
      { upsert: true },
    );
  } catch (error) {
    // E11000 means a concurrent first request already inserted the monthly row.
    if ((error as { code?: number })?.code !== 11000) throw error;
  }
}

/**
 * Atomically check monthly quota and claim the single concurrent session lease
 * for `userId`. Expired leases auto-recover without manual intervention.
 */
export async function assertAndStartVoiceSession(input: {
  userId: string;
  plan: BillingPlan;
  sessionId: string;
  now?: Date;
}): Promise<VoiceSessionLease> {
  const { userId, plan, sessionId, now = new Date() } = input;
  await connectDB();

  const safeUserId = requireNonEmptyString(userId, "userId");
  const safeSessionId = requireNonEmptyString(sessionId, "sessionId");
  const month = currentUtcMonth(now);
  const capSeconds = monthlyVoiceCapSeconds(plan);
  await ensureMonthlyUsageRow(safeUserId, month);

  const existing = await VoiceUsage.findOne({ userId: { $eq: safeUserId }, month: { $eq: month } })
    .select({ usedSeconds: 1, activeSessionId: 1, activeLeaseExpiresAt: 1 })
    .lean<{
      usedSeconds?: number;
      activeSessionId?: string | null;
      activeLeaseExpiresAt?: Date | null;
    }>();

  const preliminary = computeVoiceSessionAllowance(plan, existing?.usedSeconds ?? 0);
  if (preliminary.remainingSeconds <= 0) {
    throw new VoiceQuotaExceededError(capSeconds, 0);
  }

  const leaseExpiresAt = computeLeaseExpiresAt(preliminary.maxSessionSeconds, now);

  // Optimistic atomic claim: succeeds only if monthly quota remains AND no
  // unexpired active lease is held by another session.
  const claimed = await VoiceUsage.findOneAndUpdate(
    {
      userId: { $eq: safeUserId },
      month: { $eq: month },
      usedSeconds: { $lt: capSeconds },
      $or: [
        { activeSessionId: null },
        { activeSessionId: { $exists: false } },
        { activeLeaseExpiresAt: null },
        { activeLeaseExpiresAt: { $lte: now } },
      ],
    },
    {
      $set: {
        activeSessionId: safeSessionId,
        activeLeaseExpiresAt: leaseExpiresAt,
      },
    },
    { new: true },
  ).lean<{ usedSeconds: number; activeSessionId: string; activeLeaseExpiresAt: Date }>();

  if (!claimed) {
    const latest = await VoiceUsage.findOne({ userId: { $eq: safeUserId }, month: { $eq: month } })
      .select({ usedSeconds: 1, activeSessionId: 1, activeLeaseExpiresAt: 1 })
      .lean<{
        usedSeconds?: number;
        activeSessionId?: string | null;
        activeLeaseExpiresAt?: Date | null;
      }>();
    if (!latest || (latest.usedSeconds ?? 0) >= capSeconds) {
      throw new VoiceQuotaExceededError(capSeconds, 0);
    }
    if (latest.activeSessionId && !isVoiceLeaseExpired(latest.activeLeaseExpiresAt, now)) {
      throw new VoiceSessionActiveError(latest.activeSessionId);
    }
    // Race: lease expired or was released concurrently; retry once.
    const retry = await VoiceUsage.findOneAndUpdate(
      {
        userId: { $eq: safeUserId },
        month: { $eq: month },
        usedSeconds: { $lt: capSeconds },
        $or: [
          { activeSessionId: null },
          { activeSessionId: { $exists: false } },
          { activeLeaseExpiresAt: null },
          { activeLeaseExpiresAt: { $lte: now } },
        ],
      },
      {
        $set: {
          activeSessionId: safeSessionId,
          activeLeaseExpiresAt: leaseExpiresAt,
        },
      },
      { new: true },
    ).lean<{ usedSeconds: number; activeSessionId: string; activeLeaseExpiresAt: Date }>();

    if (!retry) {
      const check = await VoiceUsage.findOne({
        userId: { $eq: safeUserId },
        month: { $eq: month },
      })
        .select({ usedSeconds: 1, activeSessionId: 1 })
        .lean<{ usedSeconds?: number; activeSessionId?: string | null }>();
      if (!check || (check.usedSeconds ?? 0) >= capSeconds) {
        throw new VoiceQuotaExceededError(capSeconds, 0);
      }
      throw new VoiceSessionActiveError(check.activeSessionId ?? "active");
    }

    const allowance = computeVoiceSessionAllowance(plan, retry.usedSeconds);
    return {
      ...allowance,
      userId: safeUserId,
      month,
      sessionId: safeSessionId,
      leaseExpiresAt: retry.activeLeaseExpiresAt,
    };
  }

  const allowance = computeVoiceSessionAllowance(plan, claimed.usedSeconds);
  return {
    ...allowance,
    userId: safeUserId,
    month,
    sessionId: safeSessionId,
    leaseExpiresAt: claimed.activeLeaseExpiresAt,
  };
}

/**
 * Record incremental usage seconds for the active session and refresh its lease.
 */
export async function recordVoiceUsageSeconds(input: {
  userId: string;
  sessionId: string;
  durationSeconds: number;
  now?: Date;
}): Promise<{ usedSeconds: number; activeSessionId: string | null } | null> {
  const { userId, sessionId, durationSeconds, now = new Date() } = input;
  await connectDB();

  const safeUserId = requireNonEmptyString(userId, "userId");
  const safeSessionId = requireNonEmptyString(sessionId, "sessionId");
  const safeSeconds = sanitizeDurationSeconds(durationSeconds);
  // Heartbeats refresh a shorter lease grace window (180s) so an abrupt laptop close
  // does not lock out the user for a full 11 minutes.
  const refreshedLease = computeLeaseExpiresAt(Math.min(180, MAX_SESSION_SECONDS), now);

  // Match by (userId, activeSessionId) without pinning month so sessions crossing
  // UTC midnight at month-end still record usage and refresh cleanly.
  const updated = await VoiceUsage.findOneAndUpdate(
    {
      userId: { $eq: safeUserId },
      activeSessionId: { $eq: safeSessionId },
    },
    {
      ...(safeSeconds > 0 ? { $inc: { usedSeconds: safeSeconds } } : {}),
      $set: { activeLeaseExpiresAt: refreshedLease },
    },
    { new: true },
  ).lean<{ usedSeconds: number; activeSessionId: string | null }>();

  return updated
    ? { usedSeconds: updated.usedSeconds, activeSessionId: updated.activeSessionId }
    : null;
}

/**
 * Release the active session lease and record any final usage seconds atomically.
 */
export async function endVoiceSession(input: {
  userId: string;
  sessionId: string;
  durationSeconds?: number;
  now?: Date;
}): Promise<{ usedSeconds: number; released: boolean }> {
  const { userId, sessionId, durationSeconds = 0, now = new Date() } = input;
  await connectDB();

  const safeUserId = requireNonEmptyString(userId, "userId");
  const safeSessionId = requireNonEmptyString(sessionId, "sessionId");
  const month = currentUtcMonth(now);
  const safeSeconds = sanitizeDurationSeconds(durationSeconds);

  // Match by (userId, activeSessionId) without pinning month so month-rollover
  // hang-ups always release the active lease and record final seconds.
  const updated = await VoiceUsage.findOneAndUpdate(
    {
      userId: { $eq: safeUserId },
      activeSessionId: { $eq: safeSessionId },
    },
    {
      ...(safeSeconds > 0 ? { $inc: { usedSeconds: safeSeconds } } : {}),
      $set: { activeSessionId: null, activeLeaseExpiresAt: null },
    },
    { new: true },
  ).lean<{ usedSeconds: number }>();

  if (updated) {
    return { usedSeconds: updated.usedSeconds, released: true };
  }

  const current = await VoiceUsage.findOne({ userId: { $eq: safeUserId }, month: { $eq: month } })
    .select({ usedSeconds: 1 })
    .lean<{ usedSeconds?: number }>();
  return { usedSeconds: current?.usedSeconds ?? 0, released: false };
}
