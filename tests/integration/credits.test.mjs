// P6 T6.8 -- credits against a real database: atomic spend, idempotent
// grant/refund, and the quota fallback that buys a slot over the cap.
import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { MongoMemoryServer } from "mongodb-memory-server";
import mongoose from "mongoose";

const USER = "user_credits";

let mongod;
let connectDB;
let CreditLedger;
let Report;
let ReportQuota;
let grantCredits;
let consumeCredit;
let refundCredit;
let creditBalance;
let reserveReportQuota;
let releaseReportQuota;

before(async () => {
  mongod = await MongoMemoryServer.create();
  process.env.MONGO_URI = mongod.getUri("mediclarity_credits");
  ({ default: connectDB } = await import("../../src/lib/db.ts"));
  ({ default: CreditLedger } = await import("../../src/models/creditLedger.ts"));
  ({ default: Report } = await import("../../src/models/report.ts"));
  ({ default: ReportQuota } = await import("../../src/models/reportQuota.ts"));
  ({ grantCredits, consumeCredit, refundCredit, creditBalance } =
    await import("../../src/lib/credits.ts"));
  ({ reserveReportQuota, releaseReportQuota } = await import("../../src/lib/report-quota.ts"));
  await connectDB();
  await CreditLedger.init();
});

after(async () => {
  await mongoose.connection.dropDatabase().catch(() => {});
  await mongoose.disconnect().catch(() => {});
  await mongod?.stop();
});

beforeEach(async () => {
  await CreditLedger.deleteMany({});
  await Report.deleteMany({});
  await ReportQuota.deleteMany({});
});

describe("the credit ledger", () => {
  test("concurrent spends never go below zero", async () => {
    await grantCredits({ userId: USER, amount: 5, idempotencyKey: "grant:5" });
    const results = await Promise.all(
      Array.from({ length: 20 }, (_, index) =>
        consumeCredit({ userId: USER, idempotencyKey: `consume:${index}` }),
      ),
    );
    assert.equal(results.filter(Boolean).length, 5);
    assert.equal(await creditBalance(USER), 0);
    const account = await CreditLedger.findOne({ userId: USER }).lean();
    assert.equal(account.balance, 0);
    // Every successful spend has exactly one entry, and no entry is negative.
    assert.equal(account.entries.filter((entry) => entry.kind === "consume").length, 5);
    assert.ok(account.entries.every((entry) => entry.kind !== "grant" || entry.amount === 5));
  });

  test("a repeated grant or refund key applies once", async () => {
    await grantCredits({ userId: USER, amount: 10, idempotencyKey: "stripe:cs_1" });
    await grantCredits({ userId: USER, amount: 10, idempotencyKey: "stripe:cs_1" });
    assert.equal(await creditBalance(USER), 10);

    await consumeCredit({ userId: USER, idempotencyKey: "consume:r1" });
    await refundCredit({ userId: USER, consumeKey: "consume:r1" });
    await refundCredit({ userId: USER, consumeKey: "consume:r1" });
    assert.equal(await creditBalance(USER), 10);
  });

  test("a refund without a spend grants nothing extra", async () => {
    await grantCredits({ userId: USER, amount: 1, idempotencyKey: "grant:1" });
    await refundCredit({ userId: USER, consumeKey: "consume:never" });
    assert.equal(await creditBalance(USER), 1);
  });
});

describe("credits and the monthly quota", () => {
  test("expired free slots recover once without refunding persisted or active work", async () => {
    const { getReportQuota, renewReportQuota, commitReportQuota } =
      await import("../../src/lib/report-quota.ts");
    const abandoned = await reserveReportQuota(USER);
    const saved = await reserveReportQuota(USER);
    const active = await reserveReportQuota(USER);
    await Report.create({
      _id: saved.pendingReportId,
      userId: USER,
      fileUrl: "https://example.invalid/saved.pdf",
      summary: "synthetic",
      ocr: "x",
    });
    await ReportQuota.updateOne(
      { userId: USER },
      { $set: { "pending.0.expiresAt": new Date(0), "pending.1.expiresAt": new Date(0) } },
    );
    await assert.rejects(renewReportQuota(abandoned), /expired/);
    await renewReportQuota(active);
    await Promise.all([getReportQuota(USER), getReportQuota(USER)]);
    assert.equal((await getReportQuota(USER)).used, 2);
    await releaseReportQuota(abandoned);
    await commitReportQuota(saved);
    assert.equal((await getReportQuota(USER)).used, 2);
    await Promise.all([releaseReportQuota(active), releaseReportQuota(active)]);
    assert.equal((await getReportQuota(USER)).used, 1);
    assert.equal((await ReportQuota.findOne({ userId: USER })).pending.length, 0);
  });
  async function seedThreeReports() {
    for (let index = 0; index < 3; index += 1) {
      await Report.create({
        userId: USER,
        fileUrl: `https://example.invalid/${index}.pdf`,
        summary: "report",
        ocr: "x",
      });
    }
  }

  test("a credit buys the slot over the cap and is refunded on release", async () => {
    await seedThreeReports();
    assert.equal(await reserveReportQuota(USER), null);

    await grantCredits({ userId: USER, amount: 1, idempotencyKey: "grant:one" });
    const reservation = await reserveReportQuota(USER);
    assert.ok(reservation);
    assert.equal(reservation.reserved, false);
    assert.ok(reservation.creditKey);
    assert.equal(await creditBalance(USER), 0);

    await releaseReportQuota(reservation);
    assert.equal(await creditBalance(USER), 1);
  });

  test("an under-limit report does not spend a credit", async () => {
    await grantCredits({ userId: USER, amount: 1, idempotencyKey: "grant:one" });
    const reservation = await reserveReportQuota(USER);
    assert.ok(reservation);
    assert.equal(reservation.reserved, true);
    assert.equal(reservation.creditKey, undefined);
    await releaseReportQuota(reservation);
    assert.equal(await creditBalance(USER), 1);
  });
});
