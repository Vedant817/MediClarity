// F05 (reliability plan §6): health timeline — one cursor-paged feed
// over reports, corrections, appointments, consultation notes,
// medication changes and reminder completions. Effective (history)
// and recorded (app) dates stay separate; undated events sort last;
// corrections are revisions, not independent tests.
import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { MongoMemoryServer } from "mongodb-memory-server";
import mongoose from "mongoose";
import { setSession } from "./stubs/clerk-auth.mjs";

const USER = "user_timeline";
const OTHER = "user_timeline_other";

let mongod;
let connectDB;
let Report;
let LabResult;
let LabCorrection;
let Appointment;
let Medication;
let RetestReminder;
let VisitPreparation;

before(async () => {
  mongod = await MongoMemoryServer.create();
  process.env.MONGO_URI = mongod.getUri("mediclarity_timeline");
  ({ default: connectDB } = await import("../../src/lib/db.ts"));
  ({ default: Report } = await import("../../src/models/report.ts"));
  ({ default: LabResult } = await import("../../src/models/labResult.ts"));
  ({ default: LabCorrection } = await import("../../src/models/labCorrection.ts"));
  ({ default: Appointment } = await import("../../src/models/appointment.ts"));
  ({ default: Medication } = await import("../../src/models/medication.ts"));
  ({ default: RetestReminder } = await import("../../src/models/retestReminder.ts"));
  ({ default: VisitPreparation } = await import("../../src/models/visitPreparation.ts"));
  await connectDB();
  setSession(USER);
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
    LabCorrection.deleteMany({}),
    Appointment.deleteMany({}),
    Medication.deleteMany({}),
    RetestReminder.deleteMany({}),
    VisitPreparation.deleteMany({}),
  ]);

  // Old report uploaded recently: effective 2025-01-10, recorded 2026-12-30.
  await Report.create({
    userId: USER,
    fileUrl: "https://example.invalid/old.pdf",
    summary: "old",
    ocr: "x",
    reportDate: new Date("2025-01-10T00:00:00.000Z"),
    createdAt: new Date("2026-12-30T10:00:00.000Z"),
  });
  const recent = await Report.create({
    userId: USER,
    fileUrl: "https://example.invalid/recent.pdf",
    summary: "recent",
    ocr: "x",
    reportDate: new Date("2026-03-01T00:00:00.000Z"),
    createdAt: new Date("2026-03-01T12:00:00.000Z"),
    sourceLab: "City Diagnostics",
  });
  // Undated report (no printed date).
  await Report.create({
    userId: USER,
    fileUrl: "https://example.invalid/undated.pdf",
    summary: "undated",
    ocr: "x",
    createdAt: new Date("2026-01-05T12:00:00.000Z"),
  });
  // Fenced (being deleted) report must not appear.
  await Report.create({
    userId: USER,
    fileUrl: "https://example.invalid/fenced.pdf",
    summary: "fenced",
    ocr: "x",
    reportDate: new Date("2026-11-01T00:00:00.000Z"),
    deletedAt: new Date(),
  });
  // Another user's report must not appear.
  await Report.create({
    userId: OTHER,
    fileUrl: "https://example.invalid/foreign.pdf",
    summary: "foreign",
    ocr: "x",
    reportDate: new Date("2026-12-01T00:00:00.000Z"),
  });

  const lab = await LabResult.create({
    userId: USER,
    reportId: recent._id,
    test: "TSH",
    canonicalName: "TSH",
    value: 4.2,
    unit: "mIU/L",
    ucumUnit: "mIU/L",
    refMin: 0.4,
    refMax: 4.5,
    flag: "normal",
    date: new Date("2026-03-01T00:00:00.000Z"),
    source: "ocr",
    original: { test: "TSH", value: 4.2, unit: "mIU/L" },
    referenceRangeSource: "lab_provided",
    normalization: {
      version: "v",
      aliasMatched: true,
      unitConverted: false,
      loincMapping: "curated_v1",
    },
  });
  await LabCorrection.create({
    userId: USER,
    labResultId: lab._id,
    reportId: recent._id,
    state: "committed",
    before: { value: 4.2, unit: "mIU/L", test: "TSH" },
    after: { value: 4.6, unit: "mIU/L", test: "TSH" },
    createdAt: new Date("2026-03-05T10:00:00.000Z"),
  });
  // Pending corrections are not history yet.
  await LabCorrection.create({
    userId: USER,
    labResultId: lab._id,
    reportId: recent._id,
    state: "pending",
    before: { value: 4.2, unit: "mIU/L", test: "TSH" },
    after: { value: 9.9, unit: "mIU/L", test: "TSH" },
  });

  await Appointment.collection.insertOne({
    patientId: USER,
    providerId: "provider-1",
    appointmentType: "check-up",
    date: "2026-04-15",
    time: "09:00",
    reason: "Thyroid review",
    status: "attended",
    createdAt: new Date("2026-04-01T10:00:00.000Z"),
    updatedAt: new Date("2026-04-01T10:00:00.000Z"),
  });

  await Medication.insertMany([
    {
      userId: USER,
      name: "ConfirmedMed",
      source: "ocr",
      status: "active",
      confirmedAt: new Date("2026-02-01T10:00:00.000Z"),
      createdAt: new Date("2026-01-20T10:00:00.000Z"),
    },
    {
      userId: USER,
      name: "ManualMed",
      source: "manual",
      status: "active",
      createdAt: new Date("2026-02-02T10:00:00.000Z"),
    },
    {
      userId: USER,
      name: "PendingMed",
      source: "ocr",
      status: "pending",
      printedText: "PendingMed",
      createdAt: new Date("2026-02-03T10:00:00.000Z"),
    },
  ]);

  await RetestReminder.create({
    userId: USER,
    bundleId: "thyroid",
    analytes: ["TSH"],
    intervalMonths: 6,
    analyteState: { TSH: { anchorOverride: "2026-05-20" } },
    updatedAt: new Date("2026-05-20T10:00:00.000Z"),
  });

  await VisitPreparation.create({
    userId: USER,
    title: "Thyroid review",
    visitDate: "2026-06-01",
    consultationNotes: "Clinician advised a repeat in six months.",
    updatedAt: new Date("2026-06-01T13:00:00.000Z"),
  });
});

async function timeline(query = "") {
  const { GET } = await import("../../src/app/api/timeline/route.ts");
  const res = await GET(new Request(`http://localhost/api/timeline${query}`));
  return { status: res.status, body: await res.json() };
}

describe("health timeline (F05)", () => {
  test("flag off returns feature_disabled 404", async () => {
    delete process.env.FEATURE_HEALTH_TIMELINE;
    const { status, body } = await timeline();
    assert.equal(status, 404);
    assert.equal(body.feature, "healthTimeline");
    process.env.FEATURE_HEALTH_TIMELINE = "true";
  });

  test("feed orders by effective day, keeps recorded separate, undated last", async () => {
    process.env.FEATURE_HEALTH_TIMELINE = "true";
    const { status, body } = await timeline("?limit=100");
    assert.equal(status, 200);
    const kinds = body.events.map((e) => e.kind);
    assert.deepEqual(kinds, [
      "consultation_note", // 2026-06-01
      "reminder_completed", // 2026-05-20
      "appointment", // 2026-04-15
      "correction", // 2026-03-01, recorded later than its report
      "report", // 2026-03-01
      "medication_added", // 2026-02-02
      "medication_confirmed", // 2026-02-01
      "report", // 2025-01-10 (uploaded 2026-12-30)
      "report", // undated, always last
    ]);
    const oldReport = body.events[7];
    assert.equal(oldReport.effectiveDay, "2025-01-10");
    assert.equal(oldReport.recordedAt.slice(0, 10), "2026-12-30");
    assert.equal(body.events[8].undated, true);
    assert.equal(body.events[8].effectiveDay, null);

    // The revision is labelled on its report, not double-counted as a test.
    const recentReport = body.events[4];
    assert.equal(recentReport.detail.correctionCount, 1);
    assert.equal(recentReport.detail.labCount, 1);
    // Pending medicine mentions and pending corrections never appear.
    assert.ok(!JSON.stringify(body.events).includes("PendingMed"));
    assert.equal(body.events.filter((e) => e.kind === "correction").length, 1);
    // Foreign + fenced records excluded.
    assert.equal(body.coverage.totalEvents, 9);
  });

  test("cursor paging enumerates every event exactly once across the undated boundary", async () => {
    process.env.FEATURE_HEALTH_TIMELINE = "true";
    const seen = [];
    let cursor = null;
    for (;;) {
      const { status, body } = await timeline(
        cursor ? `?limit=4&cursor=${encodeURIComponent(cursor)}` : "?limit=4",
      );
      assert.equal(status, 200);
      seen.push(...body.events.map((e) => e.id));
      if (!body.hasMore) break;
      cursor = body.nextCursor;
      assert.ok(cursor);
    }
    assert.equal(seen.length, 9);
    assert.equal(new Set(seen).size, 9);
    assert.equal((await timeline("?cursor=garbage")).status, 400);
  });

  test("type and effective-date filters compose; undated excluded under a date filter", async () => {
    process.env.FEATURE_HEALTH_TIMELINE = "true";
    const reportsOnly = await timeline("?type=report,correction&limit=100");
    assert.deepEqual(
      reportsOnly.body.events.map((e) => e.kind),
      ["correction", "report", "report", "report"],
    );

    const ranged = await timeline("?from=2026-03-01&to=2026-04-30&limit=100");
    assert.deepEqual(
      ranged.body.events.map((e) => e.kind),
      ["appointment", "correction", "report"],
    );

    assert.equal((await timeline("?type=bogus")).status, 400);
    assert.equal((await timeline("?from=2026-02-30")).status, 400);
  });
});
