// F03 (reliability plan §6): doctor-visit preparation — private
// drafts behind a default-off flag, ownership-validated report /
// appointment selection, packet payloads that structurally exclude
// private text and unselected reports, and stale-source detection
// via labsVersion snapshots.
import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { MongoMemoryServer } from "mongodb-memory-server";
import mongoose from "mongoose";
import { setSession } from "./stubs/clerk-auth.mjs";

const USER = "user_visit_prep";
const OTHER = "user_visit_prep_other";
const SECRET_CONCERN = "SECRET-CONCERN-mostly-at-night";
const SECRET_NOTE = "SECRET-PRIVATE-NOTE-do-not-export";
const SECRET_CONSULT = "SECRET-CONSULTATION-now";

let mongod;
let connectDB;
let Report;
let LabResult;
let Medication;
let Appointment;
let VisitPreparation;

before(async () => {
  mongod = await MongoMemoryServer.create();
  process.env.MONGO_URI = mongod.getUri("mediclarity_visit_prep");
  ({ default: connectDB } = await import("../../src/lib/db.ts"));
  ({ default: Report } = await import("../../src/models/report.ts"));
  ({ default: LabResult } = await import("../../src/models/labResult.ts"));
  ({ default: Medication } = await import("../../src/models/medication.ts"));
  ({ default: Appointment } = await import("../../src/models/appointment.ts"));
  ({ default: VisitPreparation } = await import("../../src/models/visitPreparation.ts"));
  await connectDB();
  setSession(USER);
});

after(async () => {
  await mongoose.connection.dropDatabase().catch(() => {});
  await mongoose.disconnect().catch(() => {});
  await mongod?.stop();
});

function lab(reportId, testName, value, date) {
  return {
    userId: USER,
    reportId,
    test: testName,
    canonicalName: testName,
    value,
    unit: "u",
    ucumUnit: "u",
    refMin: 1,
    refMax: 10,
    flag: "normal",
    date: new Date(date),
    source: "ocr",
    original: { test: testName, value, unit: "u" },
    referenceRangeSource: "lab_provided",
    normalization: {
      version: "v",
      aliasMatched: true,
      unitConverted: false,
      loincMapping: "curated_v1",
    },
  };
}

let selectedReportId;
let foreignReportId;
let appointmentId;

beforeEach(async () => {
  await Promise.all([
    Report.deleteMany({}),
    LabResult.deleteMany({}),
    Medication.deleteMany({}),
    Appointment.deleteMany({}),
    VisitPreparation.deleteMany({}),
  ]);
  const selected = await Report.create({
    userId: USER,
    fileUrl: "https://example.invalid/selected.pdf",
    summary: "Selected report summary.",
    ocr: "x",
    labsVersion: 3,
    summaryLabsVersion: 3,
    reportDate: new Date("2026-03-01T00:00:00.000Z"),
  });
  const unselected = await Report.create({
    userId: USER,
    fileUrl: "https://example.invalid/unselected.pdf",
    summary: "Unselected report summary.",
    ocr: "x",
    reportDate: new Date("2026-05-01T00:00:00.000Z"),
  });
  const foreign = await Report.create({
    userId: OTHER,
    fileUrl: "https://example.invalid/foreign.pdf",
    summary: "Foreign summary.",
    ocr: "x",
  });
  selectedReportId = selected._id;
  foreignReportId = foreign._id;
  await LabResult.insertMany([
    lab(selected._id, "SelectedAnalyte", 5, "2026-03-01T00:00:00.000Z"),
    lab(unselected._id, "UnselectedAnalyte", 7, "2026-05-01T00:00:00.000Z"),
  ]);
  await Medication.insertMany([
    { userId: USER, name: "ConfirmedMed", source: "manual", status: "active" },
    {
      userId: USER,
      name: "PendingMed",
      source: "ocr",
      status: "pending",
      printedText: "PendingMed",
    },
  ]);
  const appt = await Appointment.collection.insertOne({
    patientId: USER,
    providerId: "provider-1",
    appointmentType: "check-up",
    date: "2026-06-15",
    time: "09:00",
    reason: "Review",
    status: "scheduled",
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  appointmentId = appt.insertedId;
});

async function createDraft(overrides = {}) {
  const { POST } = await import("../../src/app/api/visit-preparations/route.ts");
  return POST(
    new Request("http://localhost/api/visit-preparations", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: "Review visit",
        visitDate: "2026-06-15",
        appointmentId: String(appointmentId),
        reportIds: [String(selectedReportId)],
        concerns: SECRET_CONCERN,
        notes: SECRET_NOTE,
        questions: [
          { id: "q1", text: "First question?" },
          { id: "q2", text: "Second question?", discussed: true },
        ],
        ...overrides,
      }),
    }),
  );
}

async function patchDraft(id, body) {
  const { PATCH } = await import("../../src/app/api/visit-preparations/[id]/route.ts");
  return PATCH(
    new Request(`http://localhost/api/visit-preparations/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ id: String(id) }) },
  );
}

async function packetData(id) {
  const { GET } = await import("../../src/app/api/visit-preparations/[id]/packet-data/route.ts");
  const res = await GET(new Request("http://localhost/api/visit-preparations/x/packet-data"), {
    params: Promise.resolve({ id: String(id) }),
  });
  return { status: res.status, body: await res.json() };
}

describe("doctor visit preparation (F03)", () => {
  test("flag off returns feature_disabled 404 before auth-shaped work", async () => {
    delete process.env.FEATURE_VISIT_PREPARATION;
    const { GET } = await import("../../src/app/api/visit-preparations/route.ts");
    const res = await GET();
    assert.equal(res.status, 404);
    const body = await res.json();
    assert.equal(body.feature, "visitPreparation");
    process.env.FEATURE_VISIT_PREPARATION = "true";
  });

  test("creates a draft with a version snapshot for the selected reports only", async () => {
    process.env.FEATURE_VISIT_PREPARATION = "true";
    const res = await createDraft();
    assert.equal(res.status, 201);
    const body = await res.json();
    assert.equal(body.visitPreparation.status, "draft");
    assert.deepEqual(body.visitPreparation.reportIds, [String(selectedReportId)]);
    assert.equal(body.visitPreparation.packetVersions[String(selectedReportId)], 3);
    assert.equal(body.visitPreparation.questions.length, 2);
  });

  test("rejects foreign reports and appointments without creating a draft", async () => {
    process.env.FEATURE_VISIT_PREPARATION = "true";
    const foreignReport = await createDraft({ reportIds: [String(foreignReportId)] });
    assert.equal(foreignReport.status, 400);
    assert.equal((await foreignReport.json()).code, "SELECTION_INVALID");

    const foreignAppointment = await createDraft({
      appointmentId: String(new mongoose.Types.ObjectId()),
    });
    assert.equal(foreignAppointment.status, 400);

    assert.equal(await VisitPreparation.countDocuments({}), 0);
  });

  test("packet payload excludes private text, unselected reports, and pending medicines", async () => {
    process.env.FEATURE_VISIT_PREPARATION = "true";
    const created = await (await createDraft()).json();
    const id = created.visitPreparation.id;
    await patchDraft(id, { consultationNotes: SECRET_CONSULT });

    const { status, body } = await packetData(id);
    assert.equal(status, 200);
    const serialized = JSON.stringify(body.packet);
    assert.ok(!serialized.includes(SECRET_CONCERN), "concerns must not reach the packet");
    assert.ok(!serialized.includes(SECRET_NOTE), "private notes must not reach the packet");
    assert.ok(!serialized.includes(SECRET_CONSULT), "consultation notes must not reach the packet");
    assert.ok(!serialized.includes("UnselectedAnalyte"), "unselected report labs excluded");
    assert.ok(serialized.includes("SelectedAnalyte"), "selected report labs included");
    assert.deepEqual(body.questions, ["First question?", "Second question?"]);
    assert.deepEqual(
      body.medications.map((m) => m.name),
      ["ConfirmedMed"],
      "only confirmed (active) medicines, never pending mentions",
    );
    assert.deepEqual(body.staleReportIds, []);
    assert.deepEqual(body.reportDays, ["2026-03-01"]);
  });

  test("source changes mark the packet stale until versions are refreshed", async () => {
    process.env.FEATURE_VISIT_PREPARATION = "true";
    const created = await (await createDraft()).json();
    const id = created.visitPreparation.id;

    await Report.updateOne({ _id: selectedReportId }, { $set: { labsVersion: 4 } });
    const stale = await packetData(id);
    assert.deepEqual(stale.body.staleReportIds, [String(selectedReportId)]);

    const refreshed = await patchDraft(id, {
      refreshPacketVersions: true,
      consultationNotes: "",
    });
    assert.equal(refreshed.status, 200);
    const fresh = await packetData(id);
    assert.deepEqual(fresh.body.staleReportIds, []);
  });

  test("question reorder/discussed edits persist; foreign drafts are opaque 404s", async () => {
    process.env.FEATURE_VISIT_PREPARATION = "true";
    const created = await (await createDraft()).json();
    const id = created.visitPreparation.id;

    const reordered = await patchDraft(id, {
      questions: [
        { id: "q2", text: "Second question?", discussed: false },
        { id: "q1", text: "First question?" },
      ],
    });
    assert.equal(reordered.status, 200);
    const body = await reordered.json();
    assert.deepEqual(
      body.visitPreparation.questions.map((q) => q.id),
      ["q2", "q1"],
    );
    assert.equal(body.visitPreparation.questions[0].discussed, false);

    setSession(OTHER);
    const { GET } = await import("../../src/app/api/visit-preparations/[id]/route.ts");
    const foreign = await GET(new Request("http://localhost/api/visit-preparations/x"), {
      params: Promise.resolve({ id }),
    });
    assert.equal(foreign.status, 404);
    setSession(USER);

    const { DELETE } = await import("../../src/app/api/visit-preparations/[id]/route.ts");
    const del = await DELETE(new Request("http://localhost/api/visit-preparations/x"), {
      params: Promise.resolve({ id }),
    });
    assert.equal(del.status, 200);
    const after = await packetData(id);
    assert.equal(after.status, 404);
  });

  test("a standalone draft with no appointment and no reports is valid", async () => {
    process.env.FEATURE_VISIT_PREPARATION = "true";
    const res = await createDraft({ appointmentId: null, reportIds: [] });
    assert.equal(res.status, 201);
    const created = await res.json();
    const { status, body } = await packetData(created.visitPreparation.id);
    assert.equal(status, 200);
    assert.deepEqual(body.packet.labs, []);
    assert.deepEqual(body.reportDays, []);
  });
});
