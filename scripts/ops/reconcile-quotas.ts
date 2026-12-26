// P3 T3.7: pure reconciliation helper + CLI for stale pending report quotas.
// Identifies pending quota reservations whose lease expired without a saved
// Report document and releases them safely. Default mode is DRY RUN.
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

export interface QuotaReconciliationPlan {
  readonly quotaId: unknown;
  readonly staleReportIds: string[];
  readonly activePendingCount: number;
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
    const staleReportIds: string[] = [];
    let activePendingCount = 0;
    for (const entry of pending) {
      const id = String(entry.reportId);
      const expiresMs = new Date(entry.expiresAt).getTime();
      const expired = Number.isFinite(expiresMs) && expiresMs <= nowMs;
      if (expired && !existingReportIds.has(id)) {
        staleReportIds.push(id);
      } else {
        activePendingCount += 1;
      }
    }
    if (staleReportIds.length > 0) {
      plans.push({ quotaId: row._id, staleReportIds, activePendingCount });
    }
  }
  return plans;
}

async function main() {
  loadDotEnvIntoProcess(resolve(".env"));
  const apply = process.argv.includes("--apply");
  if (!serverEnv.MONGO_URI) throw new Error("MONGO_URI is required");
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
    if (apply) {
      for (const plan of plans) {
        const pullIds = plan.staleReportIds
          .filter((id) => mongoose.Types.ObjectId.isValid(id))
          .map((id) => new mongoose.Types.ObjectId(id));
        await db
          .collection("reportquotas")
          .updateOne({ _id: plan.quotaId as mongoose.Types.ObjectId }, {
            $pull: {
              pending: {
                reportId: { $in: [...pullIds, ...plan.staleReportIds] },
              },
            },
          } as never);
      }
    }
    const totalStale = plans.reduce((sum, p) => sum + p.staleReportIds.length, 0);
    process.stdout.write(
      `${JSON.stringify({ mode: apply ? "apply" : "dry-run", quotasAffected: plans.length, totalStale }, null, 2)}\n`,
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
