// F10 (reliability plan §6): derived health tasks — stable dedupe
// keys, idempotent derivation, source-resolved reconciliation when
// exactly one source changes, snooze expiry reopening, and the
// safety guard that critical-result tasks cannot be dismissed.
import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { MongoMemoryServer } from "mongodb-memory-server";
import mongoose from "mongoose";
import { setSession } from "./stubs/clerk-auth.mjs";

const USER = "user_tasks";
const OTHER = "user_tasks_other";

let mongod;
let connectDB;
let Report;
let LabResult;
let Medication;
let RetestReminder;
let VaultShare;
let VisitPreparation;
let HealthTask;
let calendarDay;

before(async () => {
  mongod = await MongoMemoryServer.create();
  process.env.MONGO_URI = mongod.getUri("mediclarity_health_tasks");
  ({ default: connectDB } = await import("../../src/lib/db.ts"));
  ({ default: Report } = await import("../../src/models/report.ts"));
  ({ default: LabResult } = await import("../../src/models/labResult.ts"));
  ({ default: Medication } = await import("../../src/models/medication.ts"));
  ({ default: RetestReminder } = await import("../../src/models/retestReminder.ts"));
  ({ default: VaultShare } = await import("../../src/models/vaultShare.ts"));
  ({ default: VisitPreparation } = await import("../../src/models/visitPreparation.ts"));
  ({ default: HealthTask } = await import("../../src/models/healthTask.ts"));
  ({ calendarDay } = await import("../../src/lib/report-date.ts"));
  await connectDB();
  await HealthTask.init();
  setSession(USER);
});

after(async () => {
  await mongoose.connection.dropDatabase().catch(() => {});
  await mongoose.disconnect().catch(() => {});
  await mongod?.stop();
});

function lab(reportId, canonicalName, extra = {}) {
  return {
    userId: USER,
    reportId,
    test: canonicalName,
    canonicalName,
    value: 5,
    unit: "u",
    ucumUnit: "u",
    refMin: 1,
    refMax: 10,
    flag: "normal",
    date: new Date("2026-03-01T00:00:00.000Z"),
    source: "ocr",
    original: { test: canonicalName, value: 5, unit: "u" },
    referenceRangeSource: "lab_provided",
    normalization: {
      version: "v",
      aliasMatched: true,
      unitConverted: false,
      loincMapping: "curated_v1",
    },
    ...extra,
  };
}

let reportBId;
let uncertainLabId;
let criticalLabId;
let pendingMedId;
let draftId;
let shareId;
let today;

beforeEach(async () => {
  today = calendarDay(new Date());
  await Promise.all([
    Report.deleteMany({}),
    LabResult.deleteMany({}),
    Medication.deleteMany({}),
    RetestReminder.deleteMany({}),
    VaultShare.deleteMany({}),
    VisitPreparation.deleteMany({}),
    HealthTask.deleteMany({}),
  ]);

  const reportA = await Report.create({
    userId: USER,
    fileUrl: "https://example.invalid/a.pdf",
    summary: "a",
    ocr: "x",
    reportDate: new Date("2026-03-01T00:00:00.000Z"),
  });
  const reportB = await Report.create({
    userId: USER,
    fileUrl: "https://example.invalid/b.pdf",
    summary: "b",
    ocr: "x",
    ingestStages: { extractionOutcome: "partial" },
  });
  reportBId = reportB._id;

  const uncertain = await LabResult.create(lab(reportA._id, "Ferritin", { valueGrounded: false }));
  const critical = await LabResult.create(
    lab(reportA._id, "Potassium", { labMarkedCritical: true }),
  );
  await LabResult.create(lab(reportA._id, "TSH"));
  uncertainLabId = uncertain._id;
  criticalLabId = critical._id;

  const med = await Medication.create({
    userId: USER,
    name: "PendingMed",
    source: "ocr",
    status: "pending",
    printedText: "PendingMed",
  });
  pendingMedId = med._id;

  const draft = await VisitPreparation.create({
    userId: USER,
    title: "Review",
    visitDate: today,
    questions: [
      { id: "q1", text: "Ask about repeat timing?", discussed: false },
      { id: "q2", text: "Already discussed?", discussed: true },
    ],
    followUp: { text: "Book follow-up bloods", day: today, approved: true },
    status: "draft",
  });
  draftId = draft._id;

  await RetestReminder.create({
    userId: USER,
    bundleId: "thyroid",
    analytes: ["TSH", "Free T4"],
    intervalMonths: 6,
    enabled: true,
  });

  const share = await VaultShare.create({
    reportId: reportA._id,
    ownerId: USER,
    tokenHash: "a".repeat(64),
    expiresAt: new Date(Date.now() + 3 * 86_400_000),
  });
  shareId = share._id;
});

async function listTasks(bucket = "all") {
  const { GET } = await import("../../src/app/api/tasks/route.ts");
  const res = await GET(new Request(`http://localhost/api/tasks?bucket=${bucket}`));
  return { status: res.status, body: await res.json() };
}

async function act(id, body) {
  const { POST } = await import("../../src/app/api/tasks/[id]/actions/route.ts");
  const res = await POST(
    new Request("http://localhost/api/tasks/x/actions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ id: String(id) }) },
  );
  return { status: res.status, body: await res.json() };
}

function byKey(tasks) {
  return new Map(tasks.map((t) => [t.dedupeKey, t]));
}

describe("health tasks (F10)", () => {
  test("flag off returns feature_disabled 404", async () => {
    delete process.env.FEATURE_HEALTH_TASKS;
    const { status, body } = await listTasks();
    assert.equal(status, 404);
    assert.equal(body.feature, "healthTasks");
    process.env.FEATURE_HEALTH_TASKS = "true";
  });

  test("derives one task per actionable source fact with stable dedupe keys", async () => {
    process.env.FEATURE_HEALTH_TASKS = "true";
    const { status, body } = await listTasks("all");
    assert.equal(status, 200);
    const tasks = byKey(body.tasks);
    assert.equal(tasks.get(`uncertain:${uncertainLabId}`).kind, "uncertain_row");
    assert.equal(tasks.get(`critical:${criticalLabId}`).safetyCritical, true);
    assert.equal(tasks.get(`med-pending:${pendingMedId}`).kind, "unconfirmed_medicine");
    assert.equal(tasks.get(`incomplete-report:${reportBId}`).kind, "incomplete_report");
    assert.equal(tasks.get(`visit-question:${draftId}:q1`).dueDay, today);
    assert.equal(
      tasks.has(`visit-question:${draftId}:q2`),
      false,
      "discussed question is not a task",
    );
    assert.equal(tasks.get(`visit-followup:${draftId}`).dueDay, today);
    assert.ok(
      [...tasks.keys()].some((k) => k.startsWith("reminder-no-anchor:") && k.endsWith(":Free T4")),
      "unanchored analyte becomes a task",
    );
    assert.ok(
      ![...tasks.keys()].some((k) => k.startsWith("reminder-no-anchor:") && k.endsWith(":TSH")),
      "anchored TSH (lab exists) is not a task",
    );
    const shareTask = tasks.get(`share-expiring:${shareId}`);
    assert.equal(shareTask.kind, "expiring_share");
    assert.ok(shareTask.dueDay > today, "share due day is its expiry day, in the future");

    assert.ok(body.counts["needs-review"] >= 5);
    assert.ok(body.counts.today >= 2, "visit question + follow-up due today");
    assert.ok(body.counts.upcoming >= 1, "expiring share is upcoming");
  });

  test("derivation is idempotent — repeated reads never duplicate", async () => {
    process.env.FEATURE_HEALTH_TASKS = "true";
    const first = byKey((await listTasks("all")).body.tasks);
    const second = byKey((await listTasks("all")).body.tasks);
    assert.deepEqual([...second.keys()].sort(), [...first.keys()].sort());
    assert.equal(await HealthTask.countDocuments({ userId: USER }), first.size);
  });

  test("safety items cannot be dismissed but can be completed, and completion sticks", async () => {
    process.env.FEATURE_HEALTH_TASKS = "true";
    const tasks = byKey((await listTasks("all")).body.tasks);
    const critical = tasks.get(`critical:${criticalLabId}`);

    const dismissed = await act(critical.id, { action: "dismiss" });
    assert.equal(dismissed.status, 409);
    assert.equal(dismissed.body.code, "SAFETY_TASK_NOT_DISMISSIBLE");

    const completed = await act(critical.id, { action: "complete" });
    assert.equal(completed.status, 200);
    assert.equal(completed.body.task.status, "completed");

    // Source fact still exists, but the reader's completion stands.
    const after = byKey((await listTasks("all")).body.tasks);
    assert.equal(after.get(`critical:${criticalLabId}`).status, "completed");
  });

  test("snoozed tasks reopen after their day passes", async () => {
    process.env.FEATURE_HEALTH_TASKS = "true";
    const tasks = byKey((await listTasks("all")).body.tasks);
    const uncertain = tasks.get(`uncertain:${uncertainLabId}`);

    const snoozed = await act(uncertain.id, { action: "snooze", snoozeDays: 7 });
    assert.equal(snoozed.status, 200);
    assert.equal(snoozed.body.task.status, "snoozed");
    assert.ok(snoozed.body.task.snoozedUntilDay > today);

    await HealthTask.updateOne({ _id: uncertain.id }, { $set: { snoozedUntilDay: "2000-01-01" } });
    const after = byKey((await listTasks("all")).body.tasks);
    assert.equal(after.get(`uncertain:${uncertainLabId}`).status, "open");
  });

  test("confirming one source resolves only its task", async () => {
    process.env.FEATURE_HEALTH_TASKS = "true";
    await listTasks("all");

    await Medication.updateOne(
      { _id: pendingMedId },
      { $set: { status: "active", confirmedAt: new Date() } },
    );
    let tasks = byKey((await listTasks("all")).body.tasks);
    const medTask = tasks.get(`med-pending:${pendingMedId}`);
    assert.equal(medTask.status, "completed");
    assert.equal(medTask.resolution, "source-resolved");
    assert.equal(
      tasks.get(`uncertain:${uncertainLabId}`).status,
      "open",
      "unrelated tasks untouched",
    );

    await LabResult.updateOne({ _id: uncertainLabId }, { $set: { valueGrounded: true } });
    tasks = byKey((await listTasks("all")).body.tasks);
    assert.equal(tasks.get(`uncertain:${uncertainLabId}`).status, "completed");
    assert.equal(tasks.get(`uncertain:${uncertainLabId}`).resolution, "source-resolved");

    await Report.updateOne({ _id: reportBId }, { $set: { deletedAt: new Date() } });
    tasks = byKey((await listTasks("all")).body.tasks);
    assert.equal(tasks.get(`incomplete-report:${reportBId}`).status, "completed");
  });

  test("foreign users see no tasks and cannot act on them", async () => {
    process.env.FEATURE_HEALTH_TASKS = "true";
    const mine = byKey((await listTasks("all")).body.tasks);
    const uncertain = mine.get(`uncertain:${uncertainLabId}`);

    setSession(OTHER);
    const foreign = await listTasks("all");
    assert.deepEqual(foreign.body.tasks, []);
    assert.equal((await act(uncertain.id, { action: "complete" })).status, 404);
    setSession(USER);

    assert.equal((await listTasks("bogus-bucket")).status, 400);
    assert.equal((await act(uncertain.id, { action: "explode" })).status, 400);
  });
});
