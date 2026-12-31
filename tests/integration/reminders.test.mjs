// P6 T6.4 -- reminders against a real database: the routes, the sweep's
// idempotency, quiet hours, and the PHI-free email. Identity is mocked at the
// Clerk boundary only; the email transport is a capture double.
import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { MongoMemoryServer } from "mongodb-memory-server";
import mongoose from "mongoose";
import { setSession } from "./stubs/clerk-auth.mjs";

const USER = "user_reminders";
const SECRET = "r".repeat(32);

let mongod;
let connectDB;
let Report;
let LabResult;
let RetestReminder;
let OperationReceipt;
let operationFingerprint;
let sweepRetestReminders;
let signUnsubscribe;

before(async () => {
  mongod = await MongoMemoryServer.create();
  process.env.MONGO_URI = mongod.getUri("mediclarity_reminders");
  process.env.REMINDER_SECRET = SECRET;
  ({ default: connectDB } = await import("../../src/lib/db.ts"));
  ({ default: Report } = await import("../../src/models/report.ts"));
  ({ default: LabResult } = await import("../../src/models/labResult.ts"));
  ({ default: RetestReminder } = await import("../../src/models/retestReminder.ts"));
  ({ default: OperationReceipt } = await import("../../src/models/operationReceipt.ts"));
  ({ operationFingerprint } = await import("../../src/lib/operation-receipt.ts"));
  ({ sweepRetestReminders } = await import("../../src/lib/retest-sweep.ts"));
  ({ signUnsubscribe } = await import("../../src/lib/reminder-token.ts"));
  await connectDB();
  setSession(USER);
});

after(async () => {
  await mongoose.connection.dropDatabase().catch(() => {});
  await mongoose.disconnect().catch(() => {});
  await mongod?.stop();
});

beforeEach(async () => {
  await RetestReminder.deleteMany({});
  await LabResult.deleteMany({});
  await Report.deleteMany({});
  await OperationReceipt.deleteMany({});
});

function request(path, init) {
  return new Request(`http://localhost${path}`, init);
}

async function seedReport(day) {
  const report = await Report.create({
    userId: USER,
    fileUrl: "https://example.invalid/reminder.pdf",
    summary: "report",
    ocr: "x",
  });
  await LabResult.create({
    userId: USER,
    reportId: report._id,
    test: "HbA1c",
    canonicalName: "HbA1c",
    value: 7.1,
    unit: "%",
    ucumUnit: "%",
    flag: "high",
    date: new Date(`${day}T00:00:00.000Z`),
    source: "ocr",
    original: { test: "HbA1c", value: 7.1, unit: "%" },
    referenceRangeSource: "not_provided",
    normalization: {
      version: "2026-10-15",
      aliasMatched: true,
      unitConverted: false,
      loincMapping: "curated_v1",
    },
  });
}

function captureTransport() {
  const sent = [];
  return {
    sent,
    transport: {
      send: async (message) => {
        sent.push(message);
      },
    },
  };
}

function deps(overrides = {}) {
  return {
    now: new Date("2026-04-11T05:00:00.000Z"), // 10:30 IST
    secret: SECRET,
    appUrl: "https://app.example.test",
    resolveEmail: async () => "patient@example.test",
    ...overrides,
  };
}

describe("reminder routes and sweep", () => {
  test("the route saves a reminder and reports the next due day", async () => {
    await seedReport("2026-01-10");
    const { POST, GET } = await import("../../src/app/api/reminders/route.ts");
    const created = await POST(
      request("/api/reminders", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ bundleId: "diabetes", intervalMonths: 3 }),
      }),
    );
    assert.equal(created.status, 200);

    const listed = await (await GET()).json();
    const reminder = listed.reminders.find((item) => item.bundleId === "diabetes");
    assert.equal(reminder.lastReportDay, "2026-01-10");
    assert.equal(reminder.nextDueDay, "2026-04-10");
    assert.deepEqual(listed.intervals, [3, 6, 12]);

    // A closed set: unknown bundle or interval is rejected.
    for (const body of [
      { bundleId: "cancer", intervalMonths: 3 },
      { bundleId: "diabetes", intervalMonths: 4 },
    ]) {
      const response = await POST(
        request("/api/reminders", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
      );
      assert.equal(response.status, 400, JSON.stringify(body));
    }
  });

  test("the sweep sends once per due day, with no PHI in the email", async () => {
    await seedReport("2026-01-10");
    const { POST } = await import("../../src/app/api/reminders/route.ts");
    await POST(
      request("/api/reminders", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ bundleId: "diabetes", intervalMonths: 3 }),
      }),
    );
    const { sent, transport } = captureTransport();

    const first = await sweepRetestReminders(deps({ transport }));
    assert.equal(first.sent, 1);
    assert.equal(sent.length, 1);
    assert.match(sent[0].to, /@/);
    assert.ok(sent[0].headers["List-Unsubscribe"], "one-click unsubscribe header");
    assert.equal(sent[0].headers["List-Unsubscribe-Post"], "List-Unsubscribe=One-Click");
    const content = `${sent[0].subject}\n${sent[0].text}\n${sent[0].html}`;
    for (const phi of ["HbA1c", "7.1", "Diabetes"]) assert.ok(!content.includes(phi), phi);

    const second = await sweepRetestReminders(deps({ transport }));
    assert.equal(second.sent, 0);
    assert.equal(second.skipped.already_sent, 1);
    assert.equal(sent.length, 1);
  });

  test("two concurrent sweeps cannot double-send", async () => {
    await seedReport("2026-01-10");
    await RetestReminder.create({
      userId: USER,
      bundleId: "diabetes",
      analytes: ["HbA1c", "Glucose"],
      intervalMonths: 3,
    });
    const { sent, transport } = captureTransport();
    const [a, b] = await Promise.all([
      sweepRetestReminders(deps({ transport })),
      sweepRetestReminders(deps({ transport })),
    ]);
    assert.equal(a.sent + b.sent, 1);
    assert.equal(sent.length, 1);
  });

  test("B04: a completed send receipt prevents a duplicate email after a crash", async () => {
    await seedReport("2026-01-10");
    const reminder = await RetestReminder.create({
      userId: USER,
      bundleId: "diabetes",
      analytes: ["HbA1c"],
      intervalMonths: 3,
    });
    // Simulate a previous sweep that sent the email but crashed before
    // finalizing the reminder: receipt completed, lastSentFor unset.
    await OperationReceipt.create({
      userId: USER,
      scope: "reminder-send",
      operationKey: `${reminder._id}:HbA1c@2026-04-10`,
      fingerprint: operationFingerprint({
        email: "patient@example.test",
        due: [{ analyte: "HbA1c", dueDay: "2026-04-10" }],
      }),
      state: "completed",
      leaseExpiresAt: new Date("2026-04-11T06:00:00.000Z"),
    });
    const { sent, transport } = captureTransport();
    const result = await sweepRetestReminders(deps({ transport }));
    assert.equal(sent.length, 0, "completed receipt must block the duplicate send");
    assert.equal(result.skipped.already_dispatched, 1);
    const stored = await RetestReminder.findById(reminder._id);
    assert.equal(stored.lastSentFor, "2026-04-10", "due day retires without a resend");
  });

  test("quiet hours, a missing secret and a missing transport all hold the send", async () => {
    await seedReport("2026-01-10");
    await RetestReminder.create({
      userId: USER,
      bundleId: "diabetes",
      analytes: ["HbA1c", "Glucose"],
      intervalMonths: 3,
    });
    const { sent, transport } = captureTransport();

    const quiet = await sweepRetestReminders(
      deps({ transport, now: new Date("2026-04-11T02:00:00.000Z") }), // 07:30 IST
    );
    assert.equal(quiet.sent, 0);
    assert.equal(quiet.skipped.quiet_hours, 1);

    const noSecret = await sweepRetestReminders(deps({ transport, secret: null }));
    assert.equal(noSecret.sent, 0);
    assert.equal(noSecret.skipped.no_secret, 1);

    const noTransport = await sweepRetestReminders(deps({ transport: null }));
    assert.equal(noTransport.sent, 0);
    assert.equal(noTransport.skipped.no_transport, 1);

    const noEmail = await sweepRetestReminders(deps({ transport, resolveEmail: async () => null }));
    assert.equal(noEmail.sent, 0);
    assert.equal(noEmail.skipped.no_email, 1);
    assert.equal(sent.length, 0);

    // A failed send releases the claim, so the next sweep retries.
    const failing = {
      send: async () => {
        throw new Error("provider down");
      },
    };
    const failed = await sweepRetestReminders(deps({ transport: failing }));
    assert.equal(failed.failed, 1);
    const retried = await sweepRetestReminders(deps({ transport }));
    assert.equal(retried.sent, 1);
  });

  test("unsubscribe needs a signed token and turns the reminder off", async () => {
    const reminder = await RetestReminder.create({
      userId: USER,
      bundleId: "thyroid",
      analytes: ["TSH"],
      intervalMonths: 6,
    });
    const { GET } = await import("../../src/app/api/reminders/unsubscribe/route.ts");

    const bad = await GET(request("/api/reminders/unsubscribe?token=forged"));
    assert.equal(bad.status, 400);

    const token = signUnsubscribe(String(reminder._id), SECRET);
    const good = await GET(
      request(`/api/reminders/unsubscribe?token=${encodeURIComponent(token)}`),
    );
    assert.equal(good.status, 200);
    const stored = await RetestReminder.findById(reminder._id).lean();
    assert.equal(stored.enabled, false);
  });

  test("a user only sees and deletes their own reminders", async () => {
    const other = await RetestReminder.create({
      userId: "someone_else",
      bundleId: "lipids",
      analytes: ["Total Cholesterol"],
      intervalMonths: 6,
    });
    const { GET } = await import("../../src/app/api/reminders/route.ts");
    assert.deepEqual((await (await GET()).json()).reminders, []);

    const { DELETE } = await import("../../src/app/api/reminders/[id]/route.ts");
    const response = await DELETE(request(`/api/reminders/${other._id}`, { method: "DELETE" }), {
      params: Promise.resolve({ id: String(other._id) }),
    });
    assert.equal(response.status, 404);
    assert.ok(await RetestReminder.findById(other._id));
  });

  // N01: each analyte anchors on its own newest report; a Glucose
  // report must not reset the HbA1c clock (the old bundle-max anchor).
  test("N01: per-analyte anchors — one analyte due does not move the other", async () => {
    await seedReport("2026-01-10"); // HbA1c anchor → due 2026-04-10
    await LabResult.create({
      userId: USER,
      reportId: (await Report.findOne({ userId: USER }).lean())._id,
      test: "Glucose",
      canonicalName: "Glucose",
      value: 95,
      unit: "mg/dL",
      ucumUnit: "mg/dL",
      flag: "normal",
      date: new Date("2026-04-01T00:00:00.000Z"),
      source: "ocr",
      original: { test: "Glucose", value: 95, unit: "mg/dL" },
      referenceRangeSource: "not_provided",
      normalization: {
        version: "2026-10-15",
        aliasMatched: true,
        unitConverted: false,
        loincMapping: "curated_v1",
      },
    });
    const { POST } = await import("../../src/app/api/reminders/route.ts");
    await POST(
      request("/api/reminders", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ bundleId: "diabetes", intervalMonths: 3 }),
      }),
    );
    const { sent, transport } = captureTransport();
    const first = await sweepRetestReminders(deps({ transport }));
    assert.equal(first.sent, 1);
    assert.equal(sent.length, 1);
    const stored = await RetestReminder.findOne({ userId: USER }).lean();
    assert.equal(stored.analyteState?.HbA1c?.sentFor, "2026-04-10");
    assert.equal(stored.analyteState?.Glucose?.sentFor, undefined);

    const second = await sweepRetestReminders(deps({ transport }));
    assert.equal(second.sent, 0);
    assert.equal(sent.length, 1);
  });

  test("N02: complete, snooze and skip act per analyte through the actions route", async () => {
    await seedReport("2026-01-10");
    const { POST } = await import("../../src/app/api/reminders/route.ts");
    await POST(
      request("/api/reminders", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ bundleId: "diabetes", intervalMonths: 3 }),
      }),
    );
    const reminder = await RetestReminder.findOne({ userId: USER });
    const { POST: act } = await import("../../src/app/api/reminders/actions/route.ts");
    const call = (body) =>
      act(
        request("/api/reminders/actions", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
      );

    const bad = await call({ id: String(reminder._id), analyte: "Nope", action: "complete" });
    assert.equal(bad.status, 400);

    const snoozed = await call({
      id: String(reminder._id),
      analyte: "HbA1c",
      action: "snooze",
      snoozeDays: 30,
    });
    assert.equal(snoozed.status, 200);
    const { sent, transport } = captureTransport();
    assert.equal((await sweepRetestReminders(deps({ transport }))).sent, 0);
    assert.equal(sent.length, 0);

    const completed = await call({
      id: String(reminder._id),
      analyte: "HbA1c",
      action: "complete",
      day: "2026-04-20",
    });
    assert.equal(completed.status, 200);
    const body = await completed.json();
    assert.equal(body.analyteState.anchorOverride, "2026-04-20");
    assert.equal(body.analyteState.snoozedUntil, undefined);
    assert.equal((await sweepRetestReminders(deps({ transport }))).sent, 0);

    setSession("user_someone_else");
    const foreign = await call({
      id: String(reminder._id),
      analyte: "HbA1c",
      action: "complete",
    });
    assert.equal(foreign.status, 404);
    setSession(USER);
  });

  test("N03: consent withdrawn at dispatch holds the send (fail-closed)", async () => {
    await seedReport("2026-01-10");
    const { POST } = await import("../../src/app/api/reminders/route.ts");
    await POST(
      request("/api/reminders", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ bundleId: "diabetes", intervalMonths: 3 }),
      }),
    );
    const { sent, transport } = captureTransport();
    const result = await sweepRetestReminders(
      deps({ transport, consentWithdrawn: async () => true }),
    );
    assert.equal(result.sent, 0);
    assert.equal(result.skipped.consent_off, 1);
    assert.equal(sent.length, 0);
  });
});
