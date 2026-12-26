// P3 T3.7: pure reconciliation helper + CLI for stale pending report quotas.
// Identifies pending quota reservations whose lease expired without a saved
// Report document and refunds `used` atomically using the exact predicate from
// src/lib/report-quota.ts. Default mode is DRY RUN.
import mongoose from "mongoose";
import { resolve } from "node:path";
import { loadDotEnvIntoProcess } from "../../src/lib/dotenv.ts";
import { serverEnv } from "../../src/lib/env.ts";

export interface QuotaRowLike {
  _id: unknown;
  userId: string;
  month: string;
  used: number;
  pending?: Array<{ reportId: unknown; expiresAt: Date | string }>;
}

export interface QuotaReconciliationEntry {
  readonly reportId: unknown;
  readonly expiresAt: Date | string;
}

export interface QuotaReconciliationPlan {
  readonly quotaId: unknown;
  readonly userId: string;
  readonly month: string;
  readonly staleEntries: QuotaReconciliationEntry[];
  readonly activePendingCount: number;
}

function isLocalMongoUri(uri: string): boolean {
  try {
    const normalized = uri.replace(/^mongodb(\+srv)?:\/\//, "http://");
    const host = new URL(normalized).hostname.toLowerCase().replace(/^\[|\]$/g, "");
    return host === "127.0.0.1" || host === "localhost" || host === "::1";
  } catch {
    return false;
  }
}

export function planQuotaReconciliation(
  rows: readonly QuotaRowLike[],
  existingReportIds: ReadonlySet<string>,
  nowMs: number = Date.now(),
): QuotaReconciliationPlan[] {
  const plans: QuotaReconciliationPlan[] = [];
  for (const row of rows) {
    const pending = row.pending ?? [];
    if (pending.length === 0) continue;
    const staleEntries: QuotaReconciliationEntry[] = [];
    let activePendingCount = 0;
    for (const entry of pending) {
      const id = String(entry.reportId);
      const expiresMs = new Date(entry.expiresAt).getTime();
      const expired = Number.isFinite(expiresMs) && expiresMs <= nowMs;
      if (expired && !existingReportIds.has(id)) {
        staleEntries.push({ reportId: entry.reportId, expiresAt: entry.expiresAt });
      } else {
        activePendingCount += 1;
      }
    }
    if (staleEntries.length > 0) {
      plans.push({
        quotaId: row._id,
        userId: row.userId,
        month: row.month,
        staleEntries,
        activePendingCount,
      });
    }
  }
  return plans;
}

async function main() {
  loadDotEnvIntoProcess(resolve(".env"));
  const apply = process.argv.includes("--apply");
  const allowNonLocal = process.argv.includes("--allow-non-local");
  if (!serverEnv.MONGO_URI) throw new Error("MONGO_URI is required");
  if (!isLocalMongoUri(serverEnv.MONGO_URI) && !allowNonLocal) {
    throw new Error("Refusing non-local MONGO_URI without --allow-non-local");
  }
  await mongoose.connect(serverEnv.MONGO_URI);
  try {
    const db = mongoose.connection.db;
    if (!db) throw new Error("Database handle unavailable");
    const quotas = (await db
      .collection("reportquotas")
      .find({ "pending.0": { $exists: true } })
      .toArray()) as unknown as QuotaRowLike[];
    const candidateIds = quotas.flatMap((q) => (q.pending ?? []).map((p) => p.reportId));
    const objectIds = candidateIds
      .map((id) => String(id))
      .filter((id) => mongoose.Types.ObjectId.isValid(id))
      .map((id) => new mongoose.Types.ObjectId(id));
    const existingReports = objectIds.length
      ? await db
          .collection("reports")
          .find({ _id: { $in: objectIds } }, { projection: { _id: 1 } })
          .toArray()
      : [];
    const existingSet = new Set(existingReports.map((r) => String(r._id)));
    const plans = planQuotaReconciliation(quotas, existingSet);
    let refunded = 0;
    if (apply) {
      for (const plan of plans) {
        for (const entry of plan.staleEntries) {
          // Match exact reservation predicate (src/lib/report-quota.ts) so a
          // concurrent renewal cancels the match and slots are refunded, never burned.
          const expiresAt = new Date(entry.expiresAt);
          const res = await db.collection("reportquotas").updateOne(
            {
              _id: plan.quotaId as mongoose.Types.ObjectId,
              userId: plan.userId,
              month: plan.month,
              used: { $gt: 0 },
              pending: { $elemMatch: { reportId: entry.reportId, expiresAt } },
            },
            {
              $pull: { pending: { reportId: entry.reportId, expiresAt } },
              $inc: { used: -1 },
            } as never,
          );
          refunded += res.modifiedCount ?? 0;
        }
      }
    }
    const totalStale = plans.reduce((sum, p) => sum + p.staleEntries.length, 0);
    process.stdout.write(
      `${JSON.stringify({ mode: apply ? "apply" : "dry-run", quotasAffected: plans.length, totalStale, refunded }, null, 2)}\n`,
    );
  } finally {
    await mongoose.disconnect();
  }
}

if (process.argv[1]?.endsWith("reconcile-quotas.ts")) {
  main().catch((err) => {
    process.stderr.write(
      `reconcile-quotas failed: ${err instanceof Error ? err.message : "unknown"}\n`,
    );
    process.exit(1);
  });
}
