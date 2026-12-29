// P3 T3.7 + F-SU-30 remainder: quota / paid-credit reconciliation.
//
//   node --experimental-strip-types scripts/ops/reconcile-quotas.ts [flags]
//
// Flags:
//   --apply                 apply corrections (default: dry-run, zero writes)
//   --allow-non-local       permit a non-localhost MONGO_URI
//   --match-window-hours    hours a saved report may follow a credit spend
//                           and still explain it (default: 24, max: 720)
//
// Detects, per user:
//   - stale_pending          expired quota reservations with no saved Report
//                            (the original T3.7 case; atomic $inc refund).
//   - counter_overcount /    ReportQuota.used outside the range the actual
//     counter_undercount     Report rows + live pending reservations allow
//                            for that month (historical counter leak after an
//                            interrupted ingest). Corrections move `used`
//                            only to the nearest plausible bound and are
//                            guarded on the exact value observed at scan.
//   - ledger_balance_        CreditLedger.balance differs from the sum of
//     mismatch               its append-only entries; corrected to that sum.
//   - orphaned_paid_credit   a "report over the monthly cap" credit spend
//                            with no matching refund entry and no saved
//                            Report created within the match window after
//                            the spend (the ingest was interrupted after
//                            the credit was taken). Refunded with a new
//                            `refund:<consume key>` entry, exactly like
//                            releaseReportQuota does for a live release.
//   - manual-review items    duplicate credit keys, refunds without a
//                            spend, unexpected entry amounts, invalid
//                            counters: reported, never auto-corrected
//                            (the ledger is append-only; rewriting history
//                            needs a human decision).
//
// Paid-credit matching is deliberately conservative: spends have no report
// id attached (the key is a random consume uuid), so a spend is only
// treated as interrupted when it is older than the match window AND no
// still-unmatched report was saved inside the window after it. When in
// doubt the spend is explained by a report and left alone.
//
// Safety: dry-run by default; --apply mutations are single-document atomic
// updates guarded on the values observed during the scan (a concurrent
// reserve/refund invalidates the guard and the correction is skipped, to
// be re-detected on the next run). Safe to re-run after --apply: every
// correction is idempotent. Output contains account ids and counts only —
// never report content or other PHI.
import mongoose from "mongoose";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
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

export interface CreditEntryLike {
  amount: number;
  kind: string;
  idempotencyKey: string;
  at: Date | string;
  reason?: string;
}

export interface CreditLedgerLike {
  _id: unknown;
  userId: string;
  balance: number;
  entries?: readonly CreditEntryLike[];
}

export interface ReportRefLike {
  _id: unknown;
  userId: string;
  createdAt: Date | string;
}

export interface ReconcileFlags {
  apply: boolean;
  allowNonLocal: boolean;
  matchWindowHours: number;
}

/** Hours a saved report may follow a credit spend and still explain it. */
export const DEFAULT_MATCH_WINDOW_HOURS = 24;
/** Default paid-credit match window (see PAID_CREDIT_REFUND_REASON). */
export const PAID_CREDIT_MATCH_WINDOW_MS = DEFAULT_MATCH_WINDOW_HOURS * 60 * 60 * 1000;
/** The only consumeCredit caller in src/lib/report-quota.ts uses this reason. */
export const REPORT_CAP_CONSUME_REASON = "report over the monthly cap";
/** Reason recorded on refund entries this script appends for interrupted spends. */
export const PAID_CREDIT_REFUND_REASON = "reconciliation: interrupted paid report credit";

export type QuotaDriftKind =
  | "stale_pending"
  | "counter_overcount"
  | "counter_undercount"
  | "invalid_counter"
  | "duplicate_pending"
  | "ledger_balance_mismatch"
  | "orphaned_paid_credit"
  | "orphan_refund"
  | "duplicate_credit_key"
  | "unexpected_credit_amount";

export interface QuotaDriftItem {
  kind: QuotaDriftKind;
  userId: string;
  /** True when --apply may correct this item automatically. */
  correctable: boolean;
  quotaId?: unknown;
  ledgerId?: unknown;
  month?: string;
  reportId?: unknown;
  expiresAt?: Date | string;
  consumeKey?: string;
  observedUsed?: number;
  afterStaleUsed?: number;
  expectedUsed?: number;
  correction?: number;
  observedBalance?: number;
  expectedBalance?: number;
  detail?: string;
}

export interface UserQuotaDrift {
  userId: string;
  items: QuotaDriftItem[];
}

export interface ReconcileInput {
  quotaRows: readonly QuotaRowLike[];
  reports: readonly ReportRefLike[];
  creditLedgers: readonly CreditLedgerLike[];
}

export interface DetectOptions {
  nowMs?: number;
  paidCreditMatchWindowMs?: number;
}

export interface QuotaReconciliationSummary {
  mode: "dry-run" | "apply";
  quotasAffected: number;
  totalStale: number;
  refunded: number;
  counterDrift: number;
  counterCorrectionsApplied: number;
  ledgerBalanceDrift: number;
  ledgerBalanceCorrectionsApplied: number;
  orphanedPaidCredits: number;
  paidCreditRefundsApplied: number;
  manualReviewItems: number;
  usersWithDrift: number;
  matchWindowMs: number;
  perUser: UserQuotaDrift[];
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

export function parseReconcileArgs(argv: readonly string[]): ReconcileFlags {
  const flags: ReconcileFlags = {
    apply: false,
    allowNonLocal: false,
    matchWindowHours: DEFAULT_MATCH_WINDOW_HOURS,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--apply") {
      flags.apply = true;
    } else if (arg === "--allow-non-local") {
      flags.allowNonLocal = true;
    } else if (arg === "--match-window-hours") {
      const raw = argv[index + 1] ?? "";
      index += 1;
      const value = Number(raw);
      if (!Number.isInteger(value) || value < 1 || value > 720) {
        throw new Error("--match-window-hours requires an integer between 1 and 720");
      }
      flags.matchWindowHours = value;
    } else {
      throw new Error(`Unknown flag: ${arg}`);
    }
  }
  return flags;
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

const MONTH_RE = /^\d{4}-\d{2}$/;
const CREDIT_KINDS = new Set(["grant", "consume", "refund", "expire"]);

function isReportCapConsume(entry: CreditEntryLike): boolean {
  return (
    entry.kind === "consume" &&
    entry.amount === -1 &&
    (entry.reason === undefined || entry.reason === REPORT_CAP_CONSUME_REASON)
  );
}

/**
 * Pure drift detection over already-loaded rows. No database access, so the
 * full classification is unit-testable; runQuotaReconciliation owns IO.
 */
export function detectQuotaDrift(
  input: ReconcileInput,
  options: DetectOptions = {},
): UserQuotaDrift[] {
  const nowMs = options.nowMs ?? Date.now();
  const matchWindowMs = options.paidCreditMatchWindowMs ?? PAID_CREDIT_MATCH_WINDOW_MS;
  const byUser = new Map<string, QuotaDriftItem[]>();
  const add = (item: QuotaDriftItem) => {
    const list = byUser.get(item.userId);
    if (list) list.push(item);
    else byUser.set(item.userId, [item]);
  };

  const existingReportIds = new Set(input.reports.map((r) => String(r._id)));

  // Reports grouped per user (for spend matching) and per user-month (for
  // counter bounds). Rows with an unusable timestamp cannot be attributed
  // to a month, so they take no part in either count.
  const reportTimesByUser = new Map<string, number[]>();
  const reportCountByUserMonth = new Map<string, number>();
  for (const report of input.reports) {
    if (typeof report.userId !== "string" || !report.userId) continue;
    const ms = new Date(report.createdAt).getTime();
    if (!Number.isFinite(ms)) continue;
    const list = reportTimesByUser.get(report.userId);
    if (list) list.push(ms);
    else reportTimesByUser.set(report.userId, [ms]);
    const key = `${report.userId} ${new Date(ms).toISOString().slice(0, 7)}`;
    reportCountByUserMonth.set(key, (reportCountByUserMonth.get(key) ?? 0) + 1);
  }
  for (const list of reportTimesByUser.values()) list.sort((a, b) => a - b);

  // Unrefunded report-cap spends per user-month, used to bound how far
  // `used` may legitimately sit below the saved-report count (each such
  // spend may have funded one of those reports without touching `used`).
  const unrefundedSpendsByUserMonth = new Map<string, number>();
  const unrefundedSpendsByUser = new Map<string, Array<{ key: string; atMs: number }>>();
  for (const ledger of input.creditLedgers) {
    if (typeof ledger.userId !== "string" || !ledger.userId) continue;
    const entries = ledger.entries ?? [];
    const refundKeys = new Set(
      entries.filter((e) => e.kind === "refund").map((e) => e.idempotencyKey),
    );
    const spends: Array<{ key: string; atMs: number }> = [];
    for (const entry of entries) {
      if (!isReportCapConsume(entry)) continue;
      if (refundKeys.has(`refund:${entry.idempotencyKey}`)) continue;
      const atMs = new Date(entry.at).getTime();
      if (!Number.isFinite(atMs)) continue;
      spends.push({ key: entry.idempotencyKey, atMs });
      const month = new Date(atMs).toISOString().slice(0, 7);
      const mapKey = `${ledger.userId} ${month}`;
      unrefundedSpendsByUserMonth.set(mapKey, (unrefundedSpendsByUserMonth.get(mapKey) ?? 0) + 1);
    }
    spends.sort((a, b) => a.atMs - b.atMs);
    const existing = unrefundedSpendsByUser.get(ledger.userId);
    if (existing) existing.push(...spends);
    else unrefundedSpendsByUser.set(ledger.userId, spends);
  }
  for (const list of unrefundedSpendsByUser.values()) list.sort((a, b) => a.atMs - b.atMs);

  // 1) Stale pending reservations (original T3.7 behaviour, unchanged
  //    predicate) — reported per entry so --apply can refund atomically.
  const stalePlans = planQuotaReconciliation(input.quotaRows, existingReportIds, nowMs);
  const staleCountByQuota = new Map<string, number>();
  for (const plan of stalePlans) {
    staleCountByQuota.set(
      String(plan.quotaId),
      (staleCountByQuota.get(String(plan.quotaId)) ?? 0) + plan.staleEntries.length,
    );
    for (const entry of plan.staleEntries) {
      add({
        kind: "stale_pending",
        userId: plan.userId,
        correctable: true,
        quotaId: plan.quotaId,
        month: plan.month,
        reportId: entry.reportId,
        expiresAt: entry.expiresAt,
      });
    }
  }

  // 2) Historical counter drift, evaluated on the post-stale-refund value:
  //    plausible `used` ranges from (reports + live unsaved reservations -
  //    unrefunded spends) up to (reports + live unsaved reservations).
  //    Saved reports already counted in `used` stay counted whether or not
  //    their pending entry was committed; active unsaved reservations add
  //    one each; expired unsaved reservations are the stale items above.
  for (const row of input.quotaRows) {
    if (typeof row.userId !== "string" || !row.userId) continue;
    const pending = row.pending ?? [];
    const seen = new Set<string>();
    let duplicate = false;
    const activeUnsaved = new Set<string>();
    for (const entry of pending) {
      const id = String(entry.reportId);
      if (seen.has(id)) duplicate = true;
      seen.add(id);
      const expiresMs = new Date(entry.expiresAt).getTime();
      const expired = Number.isFinite(expiresMs) && expiresMs <= nowMs;
      if (!expired && !existingReportIds.has(id)) activeUnsaved.add(id);
    }
    if (duplicate) {
      add({
        kind: "duplicate_pending",
        userId: row.userId,
        correctable: false,
        quotaId: row._id,
        month: row.month,
        detail: "same reportId appears more than once in pending; manual review",
      });
    }
    if (!MONTH_RE.test(row.month)) {
      add({
        kind: "invalid_counter",
        userId: row.userId,
        correctable: false,
        quotaId: row._id,
        month: row.month,
        observedUsed: row.used,
        detail: "month is not YYYY-MM; manual review",
      });
      continue;
    }
    if (!Number.isInteger(row.used) || row.used < 0) {
      add({
        kind: "invalid_counter",
        userId: row.userId,
        correctable: false,
        quotaId: row._id,
        month: row.month,
        observedUsed: row.used,
        detail: "used is not a non-negative integer; manual review",
      });
      continue;
    }
    const staleCount = staleCountByQuota.get(String(row._id)) ?? 0;
    const afterStaleUsed = row.used - staleCount;
    if (afterStaleUsed < 0) {
      add({
        kind: "invalid_counter",
        userId: row.userId,
        correctable: false,
        quotaId: row._id,
        month: row.month,
        observedUsed: row.used,
        afterStaleUsed,
        detail: "used is below the stale pending count; manual review",
      });
      continue;
    }
    const reportsInMonth = reportCountByUserMonth.get(`${row.userId} ${row.month}`) ?? 0;
    const expectedMax = reportsInMonth + activeUnsaved.size;
    const spendsInMonth = unrefundedSpendsByUserMonth.get(`${row.userId} ${row.month}`) ?? 0;
    const expectedMin = Math.max(0, expectedMax - spendsInMonth);
    if (afterStaleUsed > expectedMax) {
      add({
        kind: "counter_overcount",
        userId: row.userId,
        correctable: true,
        quotaId: row._id,
        month: row.month,
        observedUsed: row.used,
        afterStaleUsed,
        expectedUsed: expectedMax,
        correction: expectedMax - afterStaleUsed,
      });
    } else if (afterStaleUsed < expectedMin) {
      add({
        kind: "counter_undercount",
        userId: row.userId,
        correctable: true,
        quotaId: row._id,
        month: row.month,
        observedUsed: row.used,
        afterStaleUsed,
        expectedUsed: expectedMin,
        correction: expectedMin - afterStaleUsed,
      });
    }
  }

  // 3) Credit ledger integrity + interrupted paid spends.
  for (const ledger of input.creditLedgers) {
    if (typeof ledger.userId !== "string" || !ledger.userId) continue;
    const entries = ledger.entries ?? [];
    const keyCounts = new Map<string, number>();
    for (const entry of entries) {
      keyCounts.set(entry.idempotencyKey, (keyCounts.get(entry.idempotencyKey) ?? 0) + 1);
    }
    for (const [key, count] of keyCounts) {
      if (count > 1) {
        add({
          kind: "duplicate_credit_key",
          userId: ledger.userId,
          correctable: false,
          ledgerId: ledger._id,
          consumeKey: key,
          detail: `${count} entries share this idempotency key; manual review`,
        });
      }
    }

    const consumeKeys = new Set(
      entries.filter((e) => e.kind === "consume").map((e) => e.idempotencyKey),
    );
    let sum = 0;
    let amountsValid = true;
    for (const entry of entries) {
      if (!CREDIT_KINDS.has(entry.kind)) {
        add({
          kind: "unexpected_credit_amount",
          userId: ledger.userId,
          correctable: false,
          ledgerId: ledger._id,
          consumeKey: entry.idempotencyKey,
          detail: `unknown entry kind ${String(entry.kind)}; manual review`,
        });
      } else if (entry.kind === "consume" && entry.amount !== -1) {
        add({
          kind: "unexpected_credit_amount",
          userId: ledger.userId,
          correctable: false,
          ledgerId: ledger._id,
          consumeKey: entry.idempotencyKey,
          detail: `consume amount is ${String(entry.amount)}, expected -1; manual review`,
        });
      } else if (entry.kind === "refund" && entry.amount !== 1) {
        add({
          kind: "unexpected_credit_amount",
          userId: ledger.userId,
          correctable: false,
          ledgerId: ledger._id,
          consumeKey: entry.idempotencyKey,
          detail: `refund amount is ${String(entry.amount)}, expected 1; manual review`,
        });
      }
      if (entry.kind === "refund" && entry.idempotencyKey.startsWith("refund:")) {
        const spentKey = entry.idempotencyKey.slice("refund:".length);
        if (!consumeKeys.has(spentKey)) {
          add({
            kind: "orphan_refund",
            userId: ledger.userId,
            correctable: false,
            ledgerId: ledger._id,
            consumeKey: entry.idempotencyKey,
            detail: "refund entry has no matching spend; manual review",
          });
        }
      }
      if (Number.isFinite(entry.amount)) sum += entry.amount;
      else amountsValid = false;
    }

    if (!amountsValid) {
      add({
        kind: "unexpected_credit_amount",
        userId: ledger.userId,
        correctable: false,
        ledgerId: ledger._id,
        detail: "an entry amount is not a finite number; manual review",
      });
    } else if (!Number.isFinite(ledger.balance)) {
      add({
        kind: "ledger_balance_mismatch",
        userId: ledger.userId,
        correctable: false,
        ledgerId: ledger._id,
        observedBalance: ledger.balance,
        expectedBalance: sum,
        detail: "balance is not a finite number; manual review",
      });
    } else if (ledger.balance !== sum) {
      const correctable = Number.isInteger(sum) && sum >= 0;
      add({
        kind: "ledger_balance_mismatch",
        userId: ledger.userId,
        correctable,
        ledgerId: ledger._id,
        observedBalance: ledger.balance,
        expectedBalance: sum,
        detail: correctable ? undefined : "entry sum is negative or non-integer; manual review",
      });
    }

    // Interrupted paid spends: greedy chronological match of unrefunded
    // spends to saved reports inside the window. Anything still unmatched
    // once the window has fully elapsed is treated as interrupted.
    const spends = unrefundedSpendsByUser.get(ledger.userId) ?? [];
    const reportTimes = reportTimesByUser.get(ledger.userId) ?? [];
    const reportUsed = new Array<boolean>(reportTimes.length).fill(false);
    for (const spend of spends) {
      let matchedAt = -1;
      for (let i = 0; i < reportTimes.length; i += 1) {
        if (reportUsed[i]) continue;
        const at = reportTimes[i];
        if (at < spend.atMs) continue;
        if (at > spend.atMs + matchWindowMs) break;
        matchedAt = i;
        break;
      }
      if (matchedAt >= 0) {
        reportUsed[matchedAt] = true;
        continue;
      }
      if (spend.atMs + matchWindowMs <= nowMs) {
        add({
          kind: "orphaned_paid_credit",
          userId: ledger.userId,
          correctable: true,
          ledgerId: ledger._id,
          consumeKey: spend.key,
          detail: `spend at ${new Date(spend.atMs).toISOString()} has no refund and no report saved within ${Math.round(matchWindowMs / 3600000)}h`,
        });
      }
    }
  }

  return [...byUser.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([userId, items]) => ({ userId, items }));
}

async function applyStalePending(
  db: NonNullable<mongoose.Connection["db"]>,
  items: readonly QuotaDriftItem[],
): Promise<number> {
  let refunded = 0;
  for (const item of items) {
    if (item.kind !== "stale_pending") continue;
    const expiresAt = new Date(item.expiresAt ?? 0);
    // Match exact reservation predicate (src/lib/report-quota.ts) so a
    // concurrent renewal cancels the match and slots are refunded, never burned.
    const res = await db.collection("reportquotas").updateOne(
      {
        _id: item.quotaId as mongoose.Types.ObjectId,
        userId: item.userId,
        month: item.month,
        used: { $gt: 0 },
        pending: { $elemMatch: { reportId: item.reportId, expiresAt } },
      },
      {
        $pull: { pending: { reportId: item.reportId, expiresAt } },
        $inc: { used: -1 },
      } as never,
    );
    refunded += res.modifiedCount ?? 0;
  }
  return refunded;
}

async function applyPaidCreditRefunds(
  db: NonNullable<mongoose.Connection["db"]>,
  items: readonly QuotaDriftItem[],
  nowMs: number,
  refundsByLedger: Map<string, number>,
): Promise<number> {
  let applied = 0;
  for (const item of items) {
    if (item.kind !== "orphaned_paid_credit" || !item.consumeKey) continue;
    const refundKey = `refund:${item.consumeKey}`;
    const res = await db.collection("creditledgers").updateOne(
      {
        _id: item.ledgerId as mongoose.Types.ObjectId,
        userId: item.userId,
        $and: [
          { "entries.idempotencyKey": item.consumeKey },
          { "entries.idempotencyKey": { $ne: refundKey } },
        ],
      },
      {
        $inc: { balance: 1 },
        $push: {
          entries: {
            _id: new mongoose.Types.ObjectId(),
            amount: 1,
            kind: "refund",
            idempotencyKey: refundKey,
            reason: PAID_CREDIT_REFUND_REASON,
            at: new Date(nowMs),
          },
        },
      } as never,
    );
    if ((res.modifiedCount ?? 0) > 0) {
      applied += 1;
      const key = String(item.ledgerId);
      refundsByLedger.set(key, (refundsByLedger.get(key) ?? 0) + 1);
    }
  }
  return applied;
}

async function applyCounterCorrections(
  db: NonNullable<mongoose.Connection["db"]>,
  items: readonly QuotaDriftItem[],
): Promise<number> {
  let applied = 0;
  for (const item of items) {
    if (
      (item.kind !== "counter_overcount" && item.kind !== "counter_undercount") ||
      !item.correctable ||
      item.correction === undefined ||
      item.afterStaleUsed === undefined
    ) {
      continue;
    }
    // Guard on the exact post-stale value observed at scan time: any
    // concurrent reserve/release changes `used` and this correction is
    // skipped (the next run re-detects from fresh values).
    const res = await db.collection("reportquotas").updateOne(
      {
        _id: item.quotaId as mongoose.Types.ObjectId,
        userId: item.userId,
        month: item.month,
        used: item.afterStaleUsed,
      },
      { $inc: { used: item.correction } } as never,
    );
    applied += res.modifiedCount ?? 0;
  }
  return applied;
}

async function applyBalanceCorrections(
  db: NonNullable<mongoose.Connection["db"]>,
  items: readonly QuotaDriftItem[],
  refundsByLedger: Map<string, number>,
): Promise<number> {
  let applied = 0;
  for (const item of items) {
    if (
      item.kind !== "ledger_balance_mismatch" ||
      !item.correctable ||
      item.observedBalance === undefined ||
      item.expectedBalance === undefined
    ) {
      continue;
    }
    // Balance on disk after this run's paid-credit refunds is the observed
    // balance plus one per applied refund; the entry sum moved likewise.
    const refunds = refundsByLedger.get(String(item.ledgerId)) ?? 0;
    const expected = item.expectedBalance + refunds;
    const res = await db.collection("creditledgers").updateOne(
      {
        _id: item.ledgerId as mongoose.Types.ObjectId,
        userId: item.userId,
        balance: item.observedBalance + refunds,
      },
      { $set: { balance: expected } } as never,
    );
    applied += res.modifiedCount ?? 0;
  }
  return applied;
}

/**
 * Scan → plan → (optionally) apply. Dry-run performs no writes. Correction
 * order matters: stale refunds and paid-credit refunds move the counters
 * first, then counter bounds and ledger balances are settled against the
 * values those moves leave behind (all still guarded on scan-time values).
 */
export async function runQuotaReconciliation(
  db: NonNullable<mongoose.Connection["db"]>,
  options: {
    apply?: boolean;
    nowMs?: number;
    paidCreditMatchWindowMs?: number;
  } = {},
): Promise<QuotaReconciliationSummary> {
  const apply = options.apply ?? false;
  const nowMs = options.nowMs ?? Date.now();
  const matchWindowMs = options.paidCreditMatchWindowMs ?? PAID_CREDIT_MATCH_WINDOW_MS;

  const quotaRows = (await db
    .collection("reportquotas")
    .find({})
    .toArray()) as unknown as QuotaRowLike[];
  const reports = (await db
    .collection("reports")
    .find({}, { projection: { userId: 1, createdAt: 1 } })
    .toArray()) as unknown as ReportRefLike[];
  const creditLedgers = (await db
    .collection("creditledgers")
    .find({})
    .toArray()) as unknown as CreditLedgerLike[];

  const perUser = detectQuotaDrift(
    { quotaRows, reports, creditLedgers },
    { nowMs, paidCreditMatchWindowMs: matchWindowMs },
  );
  const items = perUser.flatMap((entry) => entry.items);
  const byKind = (kind: QuotaDriftKind) => items.filter((item) => item.kind === kind);

  const summary: QuotaReconciliationSummary = {
    mode: apply ? "apply" : "dry-run",
    quotasAffected: new Set(
      byKind("stale_pending").map((item) => `${String(item.quotaId)}|${item.userId}|${item.month}`),
    ).size,
    totalStale: byKind("stale_pending").length,
    refunded: 0,
    counterDrift: byKind("counter_overcount").length + byKind("counter_undercount").length,
    counterCorrectionsApplied: 0,
    ledgerBalanceDrift: byKind("ledger_balance_mismatch").length,
    ledgerBalanceCorrectionsApplied: 0,
    orphanedPaidCredits: byKind("orphaned_paid_credit").length,
    paidCreditRefundsApplied: 0,
    manualReviewItems: items.filter((item) => !item.correctable).length,
    usersWithDrift: perUser.length,
    matchWindowMs,
    perUser,
  };

  if (!apply) return summary;

  summary.refunded = await applyStalePending(db, items);
  const refundsByLedger = new Map<string, number>();
  summary.paidCreditRefundsApplied = await applyPaidCreditRefunds(
    db,
    items,
    nowMs,
    refundsByLedger,
  );
  summary.counterCorrectionsApplied = await applyCounterCorrections(db, items);
  summary.ledgerBalanceCorrectionsApplied = await applyBalanceCorrections(
    db,
    items,
    refundsByLedger,
  );
  return summary;
}

async function main() {
  const flags = parseReconcileArgs(process.argv.slice(2));
  loadDotEnvIntoProcess(join(dirname(fileURLToPath(import.meta.url)), "..", "..", ".env"));
  if (!serverEnv.MONGO_URI) throw new Error("MONGO_URI is required");
  if (!isLocalMongoUri(serverEnv.MONGO_URI) && !flags.allowNonLocal) {
    throw new Error("Refusing non-local MONGO_URI without --allow-non-local");
  }
  await mongoose.connect(serverEnv.MONGO_URI);
  try {
    const db = mongoose.connection.db;
    if (!db) throw new Error("Database handle unavailable");
    const summary = await runQuotaReconciliation(db, {
      apply: flags.apply,
      paidCreditMatchWindowMs: flags.matchWindowHours * 60 * 60 * 1000,
    });
    process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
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
