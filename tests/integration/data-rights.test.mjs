// Goal 6/7 DPDP: full data export (own data only, credential hashes
// excluded, audited) and account deletion (DB purge + storage destroy
// attempts + audit tombstone, other users untouched).
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { MongoMemoryServer } from "mongodb-memory-server";
import mongoose from "mongoose";
import { setSession } from "./stubs/clerk-auth.mjs";

const ALICE = "user_rights_alice";
const BOB = "user_rights_bob";

let mongod;
let connectDB;
let Report, LabResult, AuditLog, ConsentRecord, VaultShare, Subscription;

before(async () => {
  mongod = await MongoMemoryServer.create();
  process.env.MONGO_URI = mongod.getUri("mediclarity_rights");
  ({ default: connectDB } = await import("../../src/lib/db.ts"));
  ({ default: Report } = await import("../../src/models/report.ts"));
  ({ default: LabResult } = await import("../../src/models/labResult.ts"));
  ({ default: AuditLog } = await import("../../src/models/auditLog.ts"));
  ({ default: ConsentRecord } = await import("../../src/models/consentRecord.ts"));
  ({ default: VaultShare } = await import("../../src/models/vaultShare.ts"));
  ({ default: Subscription } = await import("../../src/models/subscription.ts"));
  await connectDB();
});

after(async () => {
  await mongoose.connection.dropDatabase().catch(() => {});
  await mongoose.disconnect().catch(() => {});
  await mongod?.stop();
});

async function seedUser(userId) {
  const report = await Report.create({
    userId,
    fileUrl: "https://example.invalid/r.pdf",
    summary: "s",
    ocr: "Hemoglobin 12.3",
    reportDate: new Date("2026-01-01"),
  });
  await LabResult.create({
    userId,
    reportId: report._id,
    test: "Hemoglobin (Hb)",
    canonicalName: "Hemoglobin",
    value: 12.3,
    unit: "g/dL",
    flag: "low",
    date: new Date("2026-01-01"),
    source: "ocr",
    original: { test: "Hemoglobin (Hb)", value: 12.3, unit: "g/dL" },
    referenceRangeSource: "not_provided",
    normalization: {
      version: "2026-10-15",
      aliasMatched: true,
      unitConverted: false,
      loincMapping: "none",
      mappingMethod: "exact_alias",
    },
  });
  return report;
}

describe("data export", () => {
  test("exports only the caller's data, excludes credential hashes, audits the export", async () => {
    const aliceReport = await seedUser(ALICE);
    const bobReport = await seedUser(BOB);
    await VaultShare.create({
      ownerId: ALICE,
      reportId: aliceReport._id,
      tokenHash: "secrethashvalue",
      email: "alice@example.com",
      expiresAt: new Date(Date.now() + 86400000),
    });
    await Subscription.create({
      userId: ALICE,
      plan: "pro",
      status: "active",
      stripeCustomerId: "cus_internal123",
    });

    setSession(ALICE);
    const { GET } = await import("../../src/app/api/account/export/route.ts");
    const res = await GET(new Request("http://localhost/api/account/export"));
    assert.equal(res.status, 200);
    const bundle = await res.json();
    assert.equal(bundle.reports.length, 1);
    assert.equal(String(bundle.reports[0]._id), String(aliceReport._id));
    assert.equal(bundle.labs.length, 1);
    assert.equal(bundle.subscription.plan, "pro");
    const serialized = JSON.stringify(bundle);
    assert.ok(!serialized.includes("secrethashvalue"), "share token hash must not export");
    assert.ok(!serialized.includes("cus_internal123"), "provider customer id must not export");
    assert.ok(!serialized.includes(String(bobReport._id)), "other user's report must not leak");

    const audit = await AuditLog.find({ scope: ALICE, action: "data_exported" }).lean();
    assert.equal(audit.length, 1);
  });

  test("account deletion purges user data, keeps others, leaves audit tombstone", async () => {
    // Reset Alice state from the export test above (shared in-memory DB).
    await Report.deleteMany({ userId: ALICE });
    await LabResult.deleteMany({ userId: ALICE });
    await ConsentRecord.deleteMany({ userId: ALICE });
    await VaultShare.deleteMany({ ownerId: ALICE });
    const aliceReport = await seedUser(ALICE);
    const bobReport = await seedUser(BOB);
    await ConsentRecord.create({
      userId: ALICE,
      kind: "ai_processing",
      version: "2026-12-13.v1",
      granted: true,
      source: "api",
    });

    const { deleteUserAccount } = await import("../../src/lib/account-deletion.ts");
    const deletedClerk = [];
    const report = await deleteUserAccount(ALICE, {
      deleteClerkUser: async (id) => {
        deletedClerk.push(id);
      },
    });
    assert.deepEqual(deletedClerk, [ALICE]);
    assert.equal(report.clerkDeleted, true);
    assert.equal(report.deleted.reports, 1);
    assert.equal(report.deleted.labs, 1);
    assert.equal(report.deleted.consents, 1);

    assert.equal(await Report.findById(aliceReport._id).lean(), null);
    assert.equal(await LabResult.countDocuments({ userId: ALICE }), 0);
    assert.equal(await ConsentRecord.countDocuments({ userId: ALICE }), 0);
    // Bob untouched.
    assert.ok(await Report.findById(bobReport._id).lean());
    assert.ok((await LabResult.countDocuments({ userId: BOB })) >= 1);
    // User audit scope purged; pseudonymous tombstone remains.
    assert.equal(await AuditLog.countDocuments({ scope: ALICE }), 0);
    const tombstones = await AuditLog.find({ scope: /^erasure:/ }).lean();
    assert.ok(tombstones.some((t) => t.action === "erasure_completed"));
    assert.ok(
      !JSON.stringify(tombstones).includes(ALICE),
      "tombstone must not retain the raw user id",
    );

    // Idempotent: deleting again (Clerk already gone) still succeeds.
    const again = await deleteUserAccount(ALICE, {
      deleteClerkUser: async () => {
        const err = new Error("not found");
        err.status = 404;
        throw err;
      },
    });
    assert.equal(again.deleted.reports, 0);
  });

  test("deletion route requires explicit DELETE confirmation", async () => {
    setSession(ALICE);
    const { DELETE } = await import("../../src/app/api/account/route.ts");
    const res = await DELETE(
      new Request("http://localhost/api/account", {
        method: "DELETE",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ confirm: "yes" }),
      }),
    );
    assert.equal(res.status, 400);
  });

  test("unauthenticated export is 401", async () => {
    setSession(null);
    const { GET } = await import("../../src/app/api/account/export/route.ts");
    const res = await GET(new Request("http://localhost/api/account/export"));
    assert.equal(res.status, 401);
  });
});
