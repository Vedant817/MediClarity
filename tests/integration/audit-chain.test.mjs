// P6 T2.14 -- the audit chain against a real database: concurrent appends stay
// serialized, and any tampering is detected at the exact seq.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { MongoMemoryServer } from "mongodb-memory-server";
import mongoose from "mongoose";

let mongod;
let connectDB;
let AuditLog;
let appendAuditEvent;
let verifyAuditChainForScope;

before(async () => {
  mongod = await MongoMemoryServer.create();
  process.env.MONGO_URI = mongod.getUri("mediclarity_audit");
  ({ default: connectDB } = await import("../../src/lib/db.ts"));
  ({ default: AuditLog } = await import("../../src/models/auditLog.ts"));
  ({ appendAuditEvent } = await import("../../src/lib/audit-log.ts"));
  ({ verifyAuditChainForScope } = await import("../../src/lib/audit-chain.ts"));
  await connectDB();
  await AuditLog.init();
});

after(async () => {
  await mongoose.connection.dropDatabase().catch(() => {});
  await mongoose.disconnect().catch(() => {});
  await mongod?.stop();
});

async function seed(scope, count) {
  return Promise.all(
    Array.from({ length: count }, (_, index) =>
      appendAuditEvent({
        scope,
        action: "view",
        actorId: scope,
        resourceType: "report",
        resourceId: `report_${index}`,
      }),
    ),
  );
}

async function verify(scope) {
  const events = await AuditLog.find({ scope, seq: { $exists: true } })
    .sort({ seq: 1 })
    .lean();
  return verifyAuditChainForScope(
    scope,
    events.map((event) => ({ ...event, createdAt: new Date(event.createdAt).toISOString() })),
  );
}

test("concurrent appends form one gapless chain", async () => {
  const results = await seed("user_concurrent", 6);
  assert.deepEqual(
    results.map((result) => result.seq).sort((a, b) => a - b),
    [1, 2, 3, 4, 5, 6],
  );
  assert.equal(new Set(results.map((result) => result.hash)).size, 6);
  const verified = await verify("user_concurrent");
  assert.equal(verified.ok, true);
  assert.equal(verified.count, 6);
});

test("a modified stored event is detected at its seq", async () => {
  await seed("user_modified", 3);
  await AuditLog.updateOne(
    { scope: "user_modified", seq: 2 },
    { $set: { metadata: { tampered: true } } },
  );
  const verified = await verify("user_modified");
  assert.equal(verified.ok, false);
  assert.equal(verified.seq, 2);
  assert.match(verified.reason, /hash/);
});

test("a deleted stored event is detected at its seq", async () => {
  await seed("user_deleted", 3);
  await AuditLog.deleteOne({ scope: "user_deleted", seq: 2 });
  const verified = await verify("user_deleted");
  assert.equal(verified.ok, false);
  assert.equal(verified.seq, 2);
  assert.match(verified.reason, /missing/);
});
