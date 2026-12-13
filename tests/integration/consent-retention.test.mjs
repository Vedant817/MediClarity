// Goal 6/7 DPDP slice 1: versioned consent capture/withdrawal with audit
// chain events, and retention purge honoring per-user windows.
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { MongoMemoryServer } from "mongodb-memory-server";
import mongoose from "mongoose";
import { setSession } from "./stubs/clerk-auth.mjs";

const ALICE = "user_consent_alice";
const BOB = "user_consent_bob";

let mongod;
let connectDB;
let ConsentRecord, AuditLog, Report, LabResult, UserPreference;
let recordConsent, getConsentState, purgeExpiredReports;

before(async () => {
  mongod = await MongoMemoryServer.create();
  process.env.MONGO_URI = mongod.getUri("mediclarity_consent");
  ({ default: connectDB } = await import("../../src/lib/db.ts"));
  ({ default: ConsentRecord } = await import("../../src/models/consentRecord.ts"));
  ({ default: AuditLog } = await import("../../src/models/auditLog.ts"));
  ({ default: Report } = await import("../../src/models/report.ts"));
  ({ default: LabResult } = await import("../../src/models/labResult.ts"));
  ({ default: UserPreference } = await import("../../src/models/userPreference.ts"));
  ({ recordConsent, getConsentState } = await import("../../src/lib/consent.ts"));
  ({ purgeExpiredReports } = await import("../../src/lib/retention.ts"));
  await connectDB();
});

after(async () => {
  await mongoose.connection.dropDatabase().catch(() => {});
  await mongoose.disconnect().catch(() => {});
  await mongod?.stop();
});

function invoke(handler, { method, body } = {}) {
  return handler(
    new Request("http://localhost/api/account/consent", {
      method,
      headers: body ? { "content-type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    }),
  );
}

describe("consent capture", () => {
  test("grant records versioned state and a chained audit event; withdraw flips state", async () => {
    setSession(ALICE);
    const { GET, POST } = await import("../../src/app/api/account/consent/route.ts");
    const granted = await invoke(POST, {
      method: "POST",
      body: { kind: "ai_processing", granted: true },
    });
    assert.equal(granted.status, 200);
    const grantedBody = await granted.json();
    assert.equal(grantedBody.consent.granted, true);
    assert.equal(grantedBody.consent.version, "2026-12-13.v1");

    const state = await getConsentState(ALICE);
    assert.equal(state.find((c) => c.kind === "ai_processing")?.granted, true);

    const audit = await AuditLog.find({ scope: ALICE, action: "consent_granted" }).lean();
    assert.equal(audit.length, 1);
    assert.equal(typeof audit[0].hash, "string");
    assert.equal(audit[0].seq, 1);

    const withdrawn = await invoke(POST, {
      method: "POST",
      body: { kind: "ai_processing", granted: false },
    });
    assert.equal(withdrawn.status, 200);
    const afterWithdraw = await getConsentState(ALICE);
    assert.equal(afterWithdraw.find((c) => c.kind === "ai_processing")?.granted, false);
    const withdrawAudit = await AuditLog.find({ scope: ALICE, action: "consent_withdrawn" }).lean();
    assert.equal(withdrawAudit.length, 1);
    assert.equal(withdrawAudit[0].seq, 2);

    // Bob has no state (per-user isolation).
    assert.deepEqual(await getConsentState(BOB), []);

    const getRes = await invoke(GET, { method: "GET" });
    assert.equal(getRes.status, 200);
  });

  test("hasConsent is true only for a current-version grant", async () => {
    const { hasConsent } = await import("../../src/lib/consent.ts");
    assert.equal(await hasConsent(ALICE, "analytics"), false);
    await recordConsent(ALICE, { kind: "analytics", granted: true, source: "api" });
    assert.equal(await hasConsent(ALICE, "analytics"), true);
    await recordConsent(ALICE, { kind: "analytics", granted: false, source: "api" });
    assert.equal(await hasConsent(ALICE, "analytics"), false);
    // An old-version grant does not carry forward.
    await ConsentRecord.create({
      userId: ALICE,
      kind: "marketing_email",
      version: "2020-01-01.v0",
      granted: true,
      source: "signup",
      capturedAt: new Date(),
    });
    assert.equal(await hasConsent(ALICE, "marketing_email"), false);
  });

  test("essential_processing withdrawal is rejected server-side (422)", async () => {
    setSession(ALICE);
    const { POST } = await import("../../src/app/api/account/consent/route.ts");
    const res = await invoke(POST, {
      method: "POST",
      body: { kind: "essential_processing", granted: false },
    });
    assert.equal(res.status, 422);
    const body = await res.json();
    assert.equal(body.code, "ESSENTIAL_CONSENT_LOCKED");
  });

  test("withdrawn ai_processing consent blocks AI budget consumption", async () => {
    const { consumeAiBudget, AiConsentWithdrawnError } = await import("../../src/lib/ai-budget.ts");
    const { recordConsent: record } = await import("../../src/lib/consent.ts");
    await record(ALICE, { kind: "ai_processing", granted: false, source: "api" });
    await assert.rejects(consumeAiBudget(ALICE, 1), AiConsentWithdrawnError);
    // Re-granting restores access.
    await record(ALICE, { kind: "ai_processing", granted: true, source: "api" });
    await consumeAiBudget(ALICE, 1);
  });

  test("invalid kind is 400 and unauthenticated is 401", async () => {
    setSession(ALICE);
    const { POST } = await import("../../src/app/api/account/consent/route.ts");
    const bad = await invoke(POST, { method: "POST", body: { kind: "everything", granted: true } });
    assert.equal(bad.status, 400);
    setSession(null);
    const unauth = await invoke(POST, {
      method: "POST",
      body: { kind: "analytics", granted: true },
    });
    assert.equal(unauth.status, 401);
  });
});

describe("retention purge", () => {
  test("deletes only expired reports of users who configured retention", async () => {
    const now = new Date("2026-12-13T00:00:00Z");
    const oldDate = new Date("2026-09-01T00:00:00Z");
    const recentDate = new Date("2026-12-01T00:00:00Z");
    await UserPreference.create({ userId: ALICE, reportRetentionMonths: 1 });
    const mk = (userId, reportDate) =>
      Report.create({
        userId,
        fileUrl: "https://example.invalid/x.pdf",
        summary: "s",
        ocr: "o",
        reportDate,
      });
    const oldReport = await mk(ALICE, oldDate);
    const recentReport = await mk(ALICE, recentDate);
    const bobOld = await mk(BOB, oldDate);
    await LabResult.create({
      userId: ALICE,
      reportId: oldReport._id,
      test: "Glucose",
      canonicalName: "Glucose",
      value: 100,
      unit: "mg/dL",
      flag: "normal",
      date: oldDate,
      source: "ocr",
      original: { test: "Glucose", value: 100, unit: "mg/dL" },
      referenceRangeSource: "not_provided",
      normalization: {
        version: "2026-10-15",
        aliasMatched: false,
        unitConverted: false,
        loincMapping: "none",
        mappingMethod: "none",
      },
    });

    const result = await purgeExpiredReports({ now });
    assert.equal(result.reportsDeleted, 1);
    assert.equal(await Report.findById(oldReport._id).lean(), null);
    assert.equal(await LabResult.countDocuments({ reportId: oldReport._id }), 0);
    assert.ok(await Report.findById(recentReport._id).lean());
    assert.ok(await Report.findById(bobOld._id).lean());
    const audit = await AuditLog.find({ scope: ALICE, action: "retention_purge" }).lean();
    assert.equal(audit.length, 1);
  });
});
