// F-SU-30 remainder — reconciliation apply path against a real database:
// dry-run writes nothing; --apply settles stale pending, an interrupted
// paid-credit spend, counter overcount and a drifted ledger balance in one
// run, and a second run finds nothing left to correct (idempotent).
import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { MongoMemoryServer } from "mongodb-memory-server";
import mongoose from "mongoose";

const NOW = Date.parse("2026-12-26T12:00:00Z");
const USER_A = "recon_user_a";
const USER_B = "recon_user_b";
const STALE_REPORT_ID = new mongoose.Types.ObjectId().toString();
const ACTIVE_REPORT_ID = new mongoose.Types.ObjectId().toString();

let mongod;
let runQuotaReconciliation;
let PAID_CREDIT_REFUND_REASON;

before(async () => {
  mongod = await MongoMemoryServer.create();
  process.env.MONGO_URI = mongod.getUri("mediclarity_quota_reconciliation");
  ({ runQuotaReconciliation, PAID_CREDIT_REFUND_REASON } =
    await import("../../scripts/ops/reconcile-quotas.ts"));
  await mongoose.connect(process.env.MONGO_URI);
});

after(async () => {
  await mongoose.connection.dropDatabase().catch(() => {});
  await mongoose.disconnect().catch(() => {});
  await mongod?.stop();
});

async function seed() {
  const db = mongoose.connection.db;
  await db.collection("reports").insertMany([
    {
      _id: new mongoose.Types.ObjectId(),
      userId: USER_A,
      createdAt: new Date("2026-12-18T10:00:00Z"),
    },
    {
      _id: new mongoose.Types.ObjectId(),
      userId: USER_A,
      createdAt: new Date("2026-12-19T10:00:00Z"),
    },
    {
      _id: new mongoose.Types.ObjectId(),
      userId: USER_B,
      createdAt: new Date("2026-12-20T10:10:00Z"),
    },
  ]);
  await db.collection("reportquotas").insertMany([
    {
      _id: new mongoose.Types.ObjectId(),
      userId: USER_A,
      month: "2026-12",
      used: 5,
      pending: [
        { reportId: STALE_REPORT_ID, expiresAt: new Date("2026-12-26T10:00:00Z") },
        { reportId: ACTIVE_REPORT_ID, expiresAt: new Date("2026-12-26T13:00:00Z") },
      ],
    },
    { _id: new mongoose.Types.ObjectId(), userId: USER_B, month: "2026-12", used: 1, pending: [] },
  ]);
  await db.collection("creditledgers").insertMany([
    {
      _id: new mongoose.Types.ObjectId(),
      userId: USER_A,
      // Drifted: entries sum to 4, balance says 99.
      balance: 99,
      entries: [
        {
          _id: new mongoose.Types.ObjectId(),
          amount: 5,
          kind: "grant",
          idempotencyKey: "grant:a",
          at: new Date("2026-12-15T10:00:00Z"),
        },
        {
          _id: new mongoose.Types.ObjectId(),
          amount: -1,
          kind: "consume",
          idempotencyKey: "consume:orphan-a",
          reason: "report over the monthly cap",
          at: new Date("2026-12-22T10:00:00Z"),
        },
      ],
    },
    {
      _id: new mongoose.Types.ObjectId(),
      userId: USER_B,
      balance: 4,
      entries: [
        {
          _id: new mongoose.Types.ObjectId(),
          amount: 5,
          kind: "grant",
          idempotencyKey: "grant:b",
          at: new Date("2026-12-15T10:00:00Z"),
        },
        {
          _id: new mongoose.Types.ObjectId(),
          amount: -1,
          kind: "consume",
          idempotencyKey: "consume:b",
          reason: "report over the monthly cap",
          at: new Date("2026-12-20T10:00:00Z"),
        },
      ],
    },
  ]);
}

beforeEach(async () => {
  const db = mongoose.connection.db;
  await db.collection("reports").deleteMany({});
  await db.collection("reportquotas").deleteMany({});
  await db.collection("creditledgers").deleteMany({});
  await seed();
});

describe("quota reconciliation (F-SU-30)", () => {
  test("dry-run reports every drift kind for user A and writes nothing", async () => {
    const db = mongoose.connection.db;
    const summary = await runQuotaReconciliation(db, { nowMs: NOW });
    assert.equal(summary.mode, "dry-run");
    assert.equal(summary.totalStale, 1);
    assert.equal(summary.refunded, 0);
    assert.equal(summary.counterDrift, 1);
    assert.equal(summary.counterCorrectionsApplied, 0);
    assert.equal(summary.ledgerBalanceDrift, 1);
    assert.equal(summary.orphanedPaidCredits, 1);
    assert.equal(summary.paidCreditRefundsApplied, 0);
    assert.equal(summary.usersWithDrift, 1);
    assert.equal(summary.perUser[0].userId, USER_A);

    const quotaA = await db.collection("reportquotas").findOne({ userId: USER_A });
    assert.equal(quotaA.used, 5);
    assert.equal(quotaA.pending.length, 2);
    const ledgerA = await db.collection("creditledgers").findOne({ userId: USER_A });
    assert.equal(ledgerA.balance, 99);
    assert.equal(ledgerA.entries.length, 2);
  });

  test("apply settles stale pending, orphaned credit, counter and balance; re-run is a no-op", async () => {
    const db = mongoose.connection.db;
    const applied = await runQuotaReconciliation(db, { apply: true, nowMs: NOW });
    assert.equal(applied.mode, "apply");
    assert.equal(applied.refunded, 1);
    assert.equal(applied.paidCreditRefundsApplied, 1);
    assert.equal(applied.counterCorrectionsApplied, 1);
    assert.equal(applied.ledgerBalanceCorrectionsApplied, 1);

    const quotaA = await db.collection("reportquotas").findOne({ userId: USER_A });
    // 5 - 1 (stale refund) - 1 (overcount to reports 2 + live pending 1) = 3.
    assert.equal(quotaA.used, 3);
    assert.deepEqual(
      quotaA.pending.map((p) => String(p.reportId)),
      [ACTIVE_REPORT_ID],
    );

    const ledgerA = await db.collection("creditledgers").findOne({ userId: USER_A });
    // Sum after refund entry: 5 - 1 + 1 = 5 (the drifted 99 is settled last).
    assert.equal(ledgerA.balance, 5);
    assert.equal(ledgerA.entries.length, 3);
    const refund = ledgerA.entries.find((e) => e.idempotencyKey === "refund:consume:orphan-a");
    assert.ok(refund);
    assert.equal(refund.kind, "refund");
    assert.equal(refund.amount, 1);
    assert.equal(refund.reason, PAID_CREDIT_REFUND_REASON);

    // Clean user B is untouched.
    const quotaB = await db.collection("reportquotas").findOne({ userId: USER_B });
    assert.equal(quotaB.used, 1);
    const ledgerB = await db.collection("creditledgers").findOne({ userId: USER_B });
    assert.equal(ledgerB.balance, 4);
    assert.equal(ledgerB.entries.length, 2);

    const rerun = await runQuotaReconciliation(db, { apply: true, nowMs: NOW });
    assert.equal(rerun.totalStale, 0);
    assert.equal(rerun.counterDrift, 0);
    assert.equal(rerun.ledgerBalanceDrift, 0);
    assert.equal(rerun.orphanedPaidCredits, 0);
    assert.equal(rerun.refunded, 0);
    assert.equal(rerun.paidCreditRefundsApplied, 0);
    assert.equal(rerun.counterCorrectionsApplied, 0);
    assert.equal(rerun.ledgerBalanceCorrectionsApplied, 0);
    assert.equal(rerun.usersWithDrift, 0);

    const ledgerAAfter = await db.collection("creditledgers").findOne({ userId: USER_A });
    assert.equal(ledgerAAfter.balance, 5);
    assert.equal(ledgerAAfter.entries.length, 3);
  });
});
