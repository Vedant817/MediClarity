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
    // Wave-1 strong QA W24: non-credential hashes must also stay out —
    // report content hash (document fingerprint) and HMAC'd IPs are
    // persistent identifiers, not user data. The audit chain's own
    // hash/prevHash are integrity proofs over the owner's log and DO ship.
    await Report.updateOne({ _id: aliceReport._id }, { $set: { fileHash: "filehash-seed" } });
    await ConsentRecord.create({
      userId: ALICE,
      kind: "ai_processing",
      version: "2026-12-13.v1",
      granted: false,
      source: "api",
      ipHash: "consent-ip-seed",
    });
    await AuditLog.collection.insertOne({
      scope: ALICE,
      action: "login",
      actorId: ALICE,
      resourceType: "session",
      resourceId: ALICE,
      ipHash: "audit-ip-seed",
      hash: "chainhash-seed",
      prevHash: "prevhash-seed",
      seq: 999001,
      createdAt: new Date(),
      updatedAt: new Date(),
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
    assert.ok(Array.isArray(bundle.apiJobs));
    assert.ok(Array.isArray(bundle.feedbackReports));
    const serialized = JSON.stringify(bundle);
    assert.ok(!serialized.includes("secrethashvalue"), "share token hash must not export");
    assert.ok(!serialized.includes("cus_internal123"), "provider customer id must not export");
    assert.ok(!serialized.includes("filehash-seed"), "report content hash must not export");
    assert.equal(bundle.reports[0].fileHash, undefined);
    assert.ok(!serialized.includes("consent-ip-seed"), "consent ipHash must not export");
    assert.ok(!serialized.includes("audit-ip-seed"), "audit ipHash must not export");
    const exportedConsent = bundle.consents.find((c) => c.kind === "ai_processing");
    assert.equal(exportedConsent?.ipHash, undefined);
    const exportedAudit = bundle.auditLog.find((e) => e.action === "login");
    assert.equal(exportedAudit?.ipHash, undefined);
    assert.equal(
      exportedAudit?.hash,
      "chainhash-seed",
      "audit chain integrity hash ships by design",
    );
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
    // Every other user-scoped collection must also be purged (Tech delta
    // deletion-completeness probe): billing PII, invoices, credits,
    // quotas, AI counters, and API-key credentials.
    const { default: BillingProfile } = await import("../../src/models/billingProfile.ts");
    const { default: Invoice } = await import("../../src/models/invoice.ts");
    const { default: CreditLedger } = await import("../../src/models/creditLedger.ts");
    const { default: ReportQuota } = await import("../../src/models/reportQuota.ts");
    const { default: AiUsageCounter } = await import("../../src/models/aiUsageCounter.ts");
    const { default: LlmUsageRecord } = await import("../../src/models/llmUsage.ts");
    const { default: ApiKey } = await import("../../src/models/apiKey.ts");
    const { default: ApiRateBucket } = await import("../../src/models/apiRateBucket.ts");
    await BillingProfile.create({
      userId: ALICE,
      legalName: "Alice Traders",
      gstin: "29ABCDE1234F1Z5",
    });
    await Invoice.create({
      userId: ALICE,
      provider: "stripe",
      providerInvoiceId: "in_test_1",
      status: "paid",
      amountMinor: 1900,
      currency: "USD",
    });
    await CreditLedger.create({
      userId: ALICE,
      balance: 5,
      entries: [{ amount: 5, kind: "grant", idempotencyKey: "test-credit-1", at: new Date() }],
    });
    await ReportQuota.create({ userId: ALICE, month: "2026-12", used: 1 });
    await AiUsageCounter.create({ userId: ALICE, month: "2026-12", calls: 7 });
    await LlmUsageRecord.create({
      userId: ALICE,
      task: "summary",
      model: "test-model",
      promptVersion: "summary-v1",
      inputTokens: 100,
      outputTokens: 50,
      costUsdMicro: 35,
      reportId: null,
      jobId: null,
    });
    const apiKey = await ApiKey.create({
      userId: ALICE,
      name: "k",
      keyHash: "h",
      prefix: "mc_live_",
      usageMonth: "2026-12",
    });
    await ApiRateBucket.create({
      apiKeyId: apiKey._id,
      endpoint: "/api/v1/structure",
      tokens: 5,
      updatedAt: new Date(),
    });
    // Goal-7 collections must not survive erasure either (Final Tech HIGH-1/2).
    const { default: ApiJob } = await import("../../src/models/apiJob.ts");
    const { default: FeedbackReport } = await import("../../src/models/feedbackReport.ts");
    globalThis.__apiJobModel = ApiJob;
    globalThis.__feedbackModel = FeedbackReport;
    await ApiJob.create({
      apiKeyId: apiKey._id,
      userId: ALICE,
      documentUrl: "https://example.com/r.pdf",
      status: "completed",
      result: { labs: [{ test: "Hemoglobin", value: 12.3 }] },
    });
    await FeedbackReport.create({
      userId: ALICE,
      category: "bug",
      message: "the upload button spins forever",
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
    // Completeness probe: no survivor collections remain for Alice.
    assert.equal(await BillingProfile.countDocuments({ userId: ALICE }), 0);
    assert.equal(await Invoice.countDocuments({ userId: ALICE }), 0);
    assert.equal(await CreditLedger.countDocuments({ userId: ALICE }), 0);
    assert.equal(await ReportQuota.countDocuments({ userId: ALICE }), 0);
    assert.equal(await AiUsageCounter.countDocuments({ userId: ALICE }), 0);
    assert.equal(await LlmUsageRecord.countDocuments({ userId: ALICE }), 0);
    assert.equal(await ApiKey.countDocuments({ userId: ALICE }), 0);
    assert.equal(await ApiRateBucket.countDocuments({}), 0);
    assert.equal(await globalThis.__apiJobModel.countDocuments({ userId: ALICE }), 0);
    assert.equal(await globalThis.__feedbackModel.countDocuments({ userId: ALICE }), 0);
    assert.deepEqual(report.failures, []);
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
