// B04 (reliability plan §11): scoped operation receipts give
// claim-before-effect idempotency — one outcome per key, changed
// payloads conflict, completed effects never repeat, expired or
// failed claims can be reclaimed by their next owner.
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { MongoMemoryServer } from "mongodb-memory-server";
import mongoose from "mongoose";

const USER = "user_receipts";

let mongod;
let connectDB;
let OperationReceipt;
let claimOperation, completeOperation, failOperation, operationFingerprint;

before(async () => {
  mongod = await MongoMemoryServer.create();
  process.env.MONGO_URI = mongod.getUri("mediclarity_receipts");
  ({ default: connectDB } = await import("../../src/lib/db.ts"));
  ({ default: OperationReceipt } = await import("../../src/models/operationReceipt.ts"));
  ({ claimOperation, completeOperation, failOperation, operationFingerprint } =
    await import("../../src/lib/operation-receipt.ts"));
  await connectDB();
  await OperationReceipt.init();
});

after(async () => {
  await mongoose.connection.dropDatabase().catch(() => {});
  await mongoose.disconnect().catch(() => {});
  await mongod?.stop();
});

const claim = (key, fingerprint, leaseMs = 60_000) =>
  claimOperation({ userId: USER, scope: "test-scope", operationKey: key, fingerprint, leaseMs });

describe("operation receipts (B04)", () => {
  test("first claim wins; a concurrent duplicate is in-flight; completion blocks reclaim", async () => {
    const fp = operationFingerprint({ email: "a@example.test", dueDay: "2026-04-10" });
    const first = await claim("op-1", fp);
    assert.equal(first.status, "claimed");
    assert.equal(first.reclaimed, false);

    const dup = await claim("op-1", fp);
    assert.equal(dup.status, "in-flight");

    assert.equal(await completeOperation(USER, first.receiptId), true);
    const afterComplete = await claim("op-1", fp);
    assert.equal(afterComplete.status, "completed");
  });

  test("same key with a changed payload conflicts", async () => {
    const fp1 = operationFingerprint({ email: "a@example.test" });
    const fp2 = operationFingerprint({ email: "b@example.test" });
    assert.equal((await claim("op-2", fp1)).status, "claimed");
    assert.equal((await claim("op-2", fp2)).status, "conflict");
  });

  test("failed claims reclaim immediately; expired leases reclaim after expiry", async () => {
    const fp = operationFingerprint({ n: 3 });
    const first = await claim("op-3", fp);
    assert.equal(first.status, "claimed");
    await failOperation(USER, first.receiptId);
    const reclaimed = await claim("op-3", fp);
    assert.equal(reclaimed.status, "claimed");
    assert.equal(reclaimed.reclaimed, true);

    await OperationReceipt.updateOne(
      { _id: reclaimed.receiptId },
      { $set: { leaseExpiresAt: new Date(Date.now() - 1000) } },
    );
    const afterExpiry = await claim("op-3", fp);
    assert.equal(afterExpiry.status, "claimed");
    assert.equal(afterExpiry.reclaimed, true);
  });

  test("receipts are tenant-scoped: another user cannot see or complete them", async () => {
    const fp = operationFingerprint({ n: 4 });
    const mine = await claim("op-4", fp);
    assert.equal(mine.status, "claimed");
    const theirs = await claimOperation({
      userId: "user_someone_else",
      scope: "test-scope",
      operationKey: "op-4",
      fingerprint: fp,
      leaseMs: 60_000,
    });
    assert.equal(theirs.status, "claimed", "same key under another tenant is a different receipt");
    assert.equal(await completeOperation("user_someone_else", mine.receiptId), false);
  });
});
