import { randomUUID } from "node:crypto";
import { Types } from "mongoose";
import connectDB from "@/lib/db";
import { consumeCredit, refundCredit } from "@/lib/credits";
import { getEntitlements } from "@/lib/entitlements";
import Report from "@/models/report";
import ReportQuota from "@/models/reportQuota";

function currentUtcMonth(now = new Date()) {
  return now.toISOString().slice(0, 7);
}

function utcMonthStart(now = new Date()) {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

export type ReportQuotaReservation = {
  userId: string;
  month: string;
  reserved: boolean;
  used: number;
  limit: number | null;
  entitlements: Awaited<ReturnType<typeof getEntitlements>>;
  /** Set when the slot was paid from a report credit instead of the cap. */
  creditKey?: string | null;
  pendingReportId?: string;
};

const leaseMs = 30 * 60 * 1000;

// Reconcile only expired reservations. A concurrent renewal or release
// invalidates the predicate, so no slot can be returned twice.
async function reconcileExpired(userId: string, month: string, now: Date) {
  const quota = await ReportQuota.findOne({ userId, month, "pending.expiresAt": { $lte: now } })
    .select("pending")
    .lean();
  for (const { reportId, expiresAt } of quota?.pending ?? []) {
    if (expiresAt > now) continue;
    const saved = await Report.exists({ _id: reportId, userId });
    await ReportQuota.updateOne(
      { userId, month, used: { $gt: 0 }, pending: { $elemMatch: { reportId, expiresAt } } },
      { $pull: { pending: { reportId } }, ...(!saved ? { $inc: { used: -1 } } : {}) },
    );
  }
}

export async function renewReportQuota(reservation: ReportQuotaReservation) {
  const { userId, month, pendingReportId: reportId } = reservation;
  if (!reportId) return;
  const now = new Date();
  const result = await ReportQuota.updateOne(
    { userId, month, pending: { $elemMatch: { reportId, expiresAt: { $gt: now } } } },
    { $set: { "pending.$.expiresAt": new Date(now.getTime() + leaseMs) } },
  );
  if (!result.matchedCount) throw new Error("Report reservation expired");
}

export async function commitReportQuota(reservation: ReportQuotaReservation) {
  const { userId, month, pendingReportId: reportId } = reservation;
  if (reportId)
    await ReportQuota.updateOne(
      { userId, month, "pending.reportId": reportId },
      { $pull: { pending: { reportId } } },
    );
}

/**
 * Reserve a free-plan report slot before performing paid OCR/model work.
 * The counter update is atomic, so concurrent ingests cannot all pass a
 * count-then-create check. Existing Report rows are reconciled into the
 * counter before each reservation for compatibility with pre-counter data.
 */
export async function reserveReportQuota(
  userId: string,
  reportId = new Types.ObjectId(),
): Promise<ReportQuotaReservation | null> {
  const entitlements = await getEntitlements(userId);
  if (entitlements.maxReportsPerMonth === null) {
    return {
      userId,
      month: currentUtcMonth(),
      reserved: false,
      used: 0,
      limit: null,
      entitlements,
    };
  }

  await connectDB();
  const now = new Date();
  const month = currentUtcMonth(now);
  await reconcileExpired(userId, month, now);
  const existingReports = await Report.countDocuments({
    userId,
    createdAt: { $gte: utcMonthStart(now) },
  });

  // A concurrent first reservation can win the unique upsert. Retrying reads
  // that winner and applies the same atomic limit predicate.
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      await ReportQuota.updateOne(
        { userId, month },
        { $max: { used: existingReports }, $setOnInsert: { userId, month } },
        { upsert: true },
      );
      const counter = await ReportQuota.findOneAndUpdate(
        { userId, month, used: { $lt: entitlements.maxReportsPerMonth } },
        {
          $inc: { used: 1 },
          $push: {
            pending: { reportId: String(reportId), expiresAt: new Date(now.getTime() + leaseMs) },
          },
        },
        { new: true },
      ).lean<{ used: number }>();
      if (!counter) {
        // Over the monthly cap: one credit buys the slot, atomically.
        const creditKey = `consume:${randomUUID()}`;
        const credit = await consumeCredit({
          userId,
          idempotencyKey: creditKey,
          reason: "report over the monthly cap",
        });
        if (!credit) return null;
        return {
          userId,
          month,
          reserved: false,
          used: entitlements.maxReportsPerMonth,
          limit: entitlements.maxReportsPerMonth,
          entitlements,
          creditKey,
        };
      }
      return {
        userId,
        month,
        reserved: true,
        pendingReportId: String(reportId),
        used: counter.used,
        limit: entitlements.maxReportsPerMonth,
        entitlements,
      };
    } catch (error) {
      if (
        !(typeof error === "object" && error !== null && "code" in error && error.code === 11000) ||
        attempt === 1
      ) {
        throw error;
      }
    }
  }
  return null;
}

export async function releaseReportQuota(
  reservation: ReportQuotaReservation | null,
): Promise<void> {
  if (!reservation) return;
  if (reservation.creditKey) {
    await refundCredit({
      userId: reservation.userId,
      consumeKey: reservation.creditKey,
      reason: "released reservation",
    });
  }
  if (!reservation.reserved || !reservation.pendingReportId) return;
  await connectDB();
  await ReportQuota.updateOne(
    {
      userId: reservation.userId,
      month: reservation.month,
      used: { $gt: 0 },
      "pending.reportId": reservation.pendingReportId,
    },
    { $inc: { used: -1 }, $pull: { pending: { reportId: reservation.pendingReportId } } },
  );
}

export async function getReportQuota(userId: string) {
  const entitlements = await getEntitlements(userId);
  if (entitlements.maxReportsPerMonth === null) {
    return { allowed: true, used: 0, limit: null, entitlements };
  }

  await connectDB();
  const now = new Date();
  const month = currentUtcMonth(now);
  await reconcileExpired(userId, month, now);
  const [reportCount, counter] = await Promise.all([
    Report.countDocuments({ userId, createdAt: { $gte: utcMonthStart(now) } }),
    ReportQuota.findOne({ userId, month }).select({ used: 1 }).lean<{ used?: number }>(),
  ]);
  const used = Math.max(reportCount, counter?.used ?? 0);
  return {
    allowed: used < entitlements.maxReportsPerMonth,
    used,
    limit: entitlements.maxReportsPerMonth,
    entitlements,
  };
}

export function quotaExceededResponse(quota: { used: number; limit: number | null }) {
  return Response.json(
    {
      error: "Monthly report limit reached",
      code: "REPORT_LIMIT_REACHED",
      used: quota.used,
      limit: quota.limit,
      upgradeUrl: "/pricing",
    },
    { status: 402 },
  );
}
