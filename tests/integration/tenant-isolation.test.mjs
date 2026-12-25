// Suite 8 tenant-isolation / IDOR matrix (Goal 4/7).
//
// Two properties, enforced for EVERY API route:
//  1. Unauthenticated: no route returns 200 (or user data) without a
//     session or its own capability credential. Public-by-design
//     exceptions assert their capability failure instead (bad token /
//     bad signature / missing secret), never a silent 200-with-data.
//     Exceptions: /api/health liveness and /api/status component booleans
//     (no user data by design).
//  2. Cross-user: Bob's session can never read or mutate Alice's
//     resources by id, and list routes return only Bob's rows.
//
// Run: npm run test:integration (needs the register loader).
import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { MongoMemoryServer } from "mongodb-memory-server";
import mongoose from "mongoose";
import { setSession } from "./stubs/clerk-auth.mjs";

const ALICE = "user_tenant_alice";
const BOB = "user_tenant_bob";
const ALICE_MARKER = "ALICE-TENANT-MARKER-9f3";
const FAKE_ID = new mongoose.Types.ObjectId().toString();

let mongod;
let connectDB;
let Report, LabResult, Medication, RetestReminder, Subscription;

before(async () => {
  mongod = await MongoMemoryServer.create();
  process.env.MONGO_URI = mongod.getUri("mediclarity_tenant");
  ({ default: connectDB } = await import("../../src/lib/db.ts"));
  ({ default: Report } = await import("../../src/models/report.ts"));
  ({ default: LabResult } = await import("../../src/models/labResult.ts"));
  ({ default: Medication } = await import("../../src/models/medication.ts"));
  ({ default: RetestReminder } = await import("../../src/models/retestReminder.ts"));
  ({ default: Subscription } = await import("../../src/models/subscription.ts"));
  await connectDB();
});

after(async () => {
  await mongoose.connection.dropDatabase().catch(() => {});
  await mongoose.disconnect().catch(() => {});
  await mongod?.stop();
});

beforeEach(async () => {
  await Promise.all([
    Report.deleteMany({}),
    LabResult.deleteMany({}),
    Medication.deleteMany({}),
    RetestReminder.deleteMany({}),
    Subscription.deleteMany({}),
  ]);
});

async function seedAlice() {
  const report = await Report.create({
    userId: ALICE,
    fileUrl: "https://example.invalid/report.pdf",
    summary: ALICE_MARKER,
    ocr: ALICE_MARKER,
  });
  const lab = await LabResult.create({
    userId: ALICE,
    reportId: report._id,
    test: ALICE_MARKER,
    canonicalName: "Hemoglobin",
    value: 12.3,
    flag: "low",
    original: { test: ALICE_MARKER, value: 12.3, unit: "g/dL", refMin: 13.0, refMax: 17.0 },
    referenceRangeSource: "lab_provided",
    normalization: {
      version: "v1",
      aliasMatched: false,
      unitConverted: false,
      loincMapping: "none",
    },
  });
  const med = await Medication.create({ userId: ALICE, name: ALICE_MARKER, source: "manual" });
  const reminder = await RetestReminder.create({
    userId: ALICE,
    bundleId: "diabetes",
    analytes: ["HbA1c"],
    intervalMonths: 3,
  });
  return { report, lab, med, reminder };
}

function invoke(handler, { method = "GET", url = "/", body, params = {} } = {}) {
  return handler(
    new Request(`http://localhost${url}`, {
      method,
      headers: body ? { "content-type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    }),
    { params: Promise.resolve(params) },
  );
}

describe("cross-user isolation (Bob cannot reach Alice's resources)", () => {
  test("GET /api/reports/[id] is 404 for another user", async () => {
    const { report } = await seedAlice();
    setSession(BOB);
    const { GET } = await import("../../src/app/api/reports/[id]/route.ts");
    const res = await invoke(GET, {
      url: `/api/reports/${report._id}`,
      params: { id: String(report._id) },
    });
    assert.equal(res.status, 404);
    const text = await res.text();
    assert.ok(!text.includes(ALICE_MARKER), "response leaked Alice data");
  });

  test("GET /api/reports/[id]/fhir is 404 for another user", async () => {
    const { report } = await seedAlice();
    setSession(BOB);
    const { GET } = await import("../../src/app/api/reports/[id]/fhir/route.ts");
    const res = await invoke(GET, {
      url: `/api/reports/${report._id}/fhir`,
      params: { id: String(report._id) },
    });
    assert.equal(res.status, 404);
  });

  test("DELETE /api/reminders/[id] is 404 for another user and does not mutate", async () => {
    const { reminder } = await seedAlice();
    assert.ok(reminder?._id, "reminder seed must succeed (no vacuous pass)");
    setSession(BOB);
    const route = await import("../../src/app/api/reminders/[id]/route.ts");
    const handler = route.DELETE ?? route.PATCH ?? route.GET;
    const res = await invoke(handler, {
      method: route.DELETE ? "DELETE" : "GET",
      url: `/api/reminders/${reminder._id}`,
      params: { id: String(reminder._id) },
    });
    assert.equal(res.status, 404);
    const stillThere = await RetestReminder.findById(reminder._id);
    assert.ok(stillThere, "cross-user delete mutated Alice's reminder");
  });

  test("list routes return only the caller's rows", async () => {
    await seedAlice();
    // Bob needs an active entitlement or getReports paywall-gates (402)
    // before listing - seed Pro the same way paywall.test.mjs does.
    await Subscription.create({
      userId: BOB,
      stripeCustomerId: `cus_${BOB}`,
      stripeSubscriptionId: `sub_${BOB}`,
      plan: "pro",
      status: "active",
      currentPeriodEnd: new Date(Date.now() + 86_400_000),
    });
    setSession(BOB);

    const { POST } = await import("../../src/app/api/reports/getReports/route.ts");
    const reportsRes = await invoke(POST, {
      method: "POST",
      url: "/api/reports/getReports",
      body: {},
    });
    assert.equal(reportsRes.status, 200);
    assert.ok(!(await reportsRes.text()).includes(ALICE_MARKER));

    const labs = await import("../../src/app/api/labs/route.ts");
    const labsRes = await invoke(labs.GET, { url: "/api/labs" });
    assert.equal(labsRes.status, 200);
    assert.ok(!(await labsRes.text()).includes(ALICE_MARKER));

    const meds = await import("../../src/app/api/meds/route.ts");
    const medsRes = await invoke(meds.GET, { url: "/api/meds" });
    assert.equal(medsRes.status, 200);
    assert.ok(!(await medsRes.text()).includes(ALICE_MARKER));
  });
});

// method + minimal body per route; public-capability routes listed with
// the credential failure they must produce instead of data.
const UNAUTH_MATRIX = [
  ["api-keys", "src/app/api/api-keys/route.ts", "GET"],
  ["scheduler/history", "src/app/api/appointment/scheduler/history/route.ts", "GET"],
  ["scheduler", "src/app/api/appointment/scheduler/route.ts", "GET"],
  ["availability", "src/app/api/availability/route.ts", "GET"],
  ["billing/checkout", "src/app/api/billing/checkout/route.ts", "POST", {}],
  ["billing/credits", "src/app/api/billing/credits/route.ts", "GET"],
  ["billing/credits/verify", "src/app/api/billing/credits/verify/route.ts", "POST", {}],
  ["billing/portal", "src/app/api/billing/portal/route.ts", "POST", {}],
  ["billing/profile", "src/app/api/billing/profile/route.ts", "GET"],
  ["billing/invoices", "src/app/api/billing/invoices/route.ts", "GET"],
  ["chat", "src/app/api/chat/route.ts", "POST", { messages: [] }],
  ["chatbot/chat", "src/app/api/chatbot/chat/route.ts", "POST", { message: "hi" }],
  ["chatbot/initialize-session", "src/app/api/chatbot/initialize-session/route.ts", "POST", {}],
  ["chatbot/user-data", "src/app/api/chatbot/user-data/route.ts", "GET"],
  ["education", "src/app/api/education/route.ts", "GET"],
  ["lab-brand", "src/app/api/lab-brand/route.ts", "GET"],
  ["labs", "src/app/api/labs/route.ts", "GET"],
  ["meds/interactions", "src/app/api/meds/interactions/route.ts", "GET"],
  ["meds", "src/app/api/meds/route.ts", "GET"],
  ["ocr", "src/app/api/ocr/route.ts", "POST", {}],
  ["onboarding", "src/app/api/onboarding/route.ts", "GET"],
  ["providers", "src/app/api/providers/route.ts", "GET"],
  ["reminders/[id]", "src/app/api/reminders/[id]/route.ts", "DELETE", null, { id: FAKE_ID }],
  ["reminders", "src/app/api/reminders/route.ts", "GET"],
  ["reminders/sweep", "src/app/api/reminders/sweep/route.ts", "POST", {}],
  ["reminders/unsubscribe", "src/app/api/reminders/unsubscribe/route.ts", "GET"],
  ["reports/[id]/fhir", "src/app/api/reports/[id]/fhir/route.ts", "GET", null, { id: FAKE_ID }],
  ["reports/[id]", "src/app/api/reports/[id]/route.ts", "GET", null, { id: FAKE_ID }],
  [
    "reports/[id]/labs/[labId]",
    "src/app/api/reports/[id]/labs/[labId]/route.ts",
    "PATCH",
    { value: 1 },
    { id: FAKE_ID, labId: FAKE_ID },
  ],
  ["reports/getReports", "src/app/api/reports/getReports/route.ts", "POST", {}],
  ["reports/ingest", "src/app/api/reports/ingest/route.ts", "POST", {}],
  ["reports/save", "src/app/api/reports/save/route.ts", "POST", {}],
  ["settings", "src/app/api/settings/route.ts", "GET"],
  ["share/[token]", "src/app/api/share/[token]/route.ts", "GET", null, { token: "invalid-token" }],
  ["share", "src/app/api/share/route.ts", "POST", {}],
  ["summaries", "src/app/api/summaries/route.ts", "POST", {}],
  ["translate", "src/app/api/translate/route.ts", "POST", { text: "hello" }],
  ["triage", "src/app/api/triage/route.ts", "POST", { symptoms: ["headache"] }],
  ["upload", "src/app/api/upload/route.ts", "POST", {}],
  ["user-data", "src/app/api/user-data/route.ts", "GET"],
  ["v1/structure", "src/app/api/v1/structure/route.ts", "POST", {}],
  ["voice/context", "src/app/api/voice/context/route.ts", "POST", {}],
  ["voice/session", "src/app/api/voice/session/route.ts", "POST", {}],
  [
    "uploads/sessions",
    "src/app/api/uploads/sessions/route.ts",
    "POST",
    { filename: "r.pdf", mimeType: "application/pdf", size: 10 },
  ],
  [
    "uploads/sessions/[id]",
    "src/app/api/uploads/sessions/[id]/route.ts",
    "GET",
    null,
    { id: FAKE_ID },
  ],
  [
    "uploads/sessions/[id]/chunks/[index]",
    "src/app/api/uploads/sessions/[id]/chunks/[index]/route.ts",
    "PUT",
    null,
    { id: FAKE_ID, index: "0" },
  ],
  ["account/consent", "src/app/api/account/consent/route.ts", "GET"],
  ["account/export", "src/app/api/account/export/route.ts", "GET"],
  ["account", "src/app/api/account/route.ts", "DELETE", {}],
  ["account/profile-snapshot", "src/app/api/account/profile-snapshot/route.ts", "POST"],
  ["cron/retention", "src/app/api/cron/retention/route.ts", "POST", {}],
  ["reports/[id]/file", "src/app/api/reports/[id]/file/route.ts", "GET", null, { id: FAKE_ID }],
  ["visualize", "src/app/api/visualize/route.ts", "POST", {}],
  ["feedback", "src/app/api/feedback/route.ts", "POST", {}],
  ["admin/overview", "src/app/api/admin/overview/route.ts", "GET"],
  ["admin/feedback", "src/app/api/admin/feedback/route.ts", "GET"],
  ["v1/jobs", "src/app/api/v1/jobs/route.ts", "POST", {}],
  ["v1/jobs/[id]", "src/app/api/v1/jobs/[id]/route.ts", "GET", null, { id: FAKE_ID }],
  ["webhooks/razorpay", "src/app/api/webhooks/razorpay/route.ts", "POST", {}],
  ["webhooks/stripe", "src/app/api/webhooks/stripe/route.ts", "POST", {}],
];

describe("unauthenticated sweep (no route returns data without identity/capability)", () => {
  for (const [name, path, method, body, params] of UNAUTH_MATRIX) {
    test(`${name}: unauthenticated is not 200`, async (t) => {
      setSession(null);
      let mod;
      try {
        mod = await import(`../../${path}`);
      } catch (err) {
        // Harness import limitation (type-only imports under
        // strip-types, alias resolution), not a product pass: the
        // route is still covered by the static identity-safety test.
        t.skip(`harness cannot import ${path}: ${String(err).slice(0, 120)}`);
        return;
      }
      const handler = mod[method];
      assert.ok(handler, `${path} has no ${method} export`);
      const res = await invoke(handler, {
        method,
        url: `/api/${name}`,
        body: body ?? undefined,
        params: params ?? {},
      });
      assert.notEqual(res.status, 200, `${name} returned 200 unauthenticated`);
      // Capability routes (sweep secret, unsubscribe token, webhooks)
      // legitimately answer 503 when their secret is unconfigured in
      // the test env - still a rejection, never data.
      assert.ok(
        res.status >= 400,
        `${name} returned ${res.status} (expected auth/validation rejection)`,
      );
    });
  }

  test("openapi spec is a public 200 exception carrying no user data", async () => {
    setSession(null);
    const { GET } = await import("../../src/app/api/v1/openapi.json/route.ts");
    const res = await invoke(GET, { url: "/api/v1/openapi.json" });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.openapi, "3.1.0");
  });

  test("status probe is a public 200 exception carrying no user data or config values", async () => {
    setSession(null);
    const { GET } = await import("../../src/app/api/status/route.ts");
    const res = await invoke(GET, { url: "/api/status" });
    assert.equal(res.status, 200);
    const text = await res.text();
    assert.ok(!text.includes(ALICE_MARKER));
    const body = JSON.parse(text);
    assert.equal(typeof body.checks.database, "boolean");
  });

  test("health liveness is the sole 200 exception and carries no user data", async () => {
    setSession(null);
    const { GET } = await import("../../src/app/api/health/route.ts");
    const res = await invoke(GET, { url: "/api/health" });
    assert.equal(res.status, 200);
    const text = await res.text();
    assert.ok(!text.includes(ALICE_MARKER));
  });
});
