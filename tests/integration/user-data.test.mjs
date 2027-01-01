// P6 -- /api/user-data is bounded: its response does not grow with the
// appointment history, and its counters still match the stored rows.
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { MongoMemoryServer } from "mongodb-memory-server";
import mongoose from "mongoose";
import { setSession } from "./stubs/clerk-auth.mjs";

const USER = "user_dashboard";

let mongod;
let connectDB;
let Report;
let Appointment;
let Medication;
let LabResult;
let Subscription;

before(async () => {
  mongod = await MongoMemoryServer.create();
  process.env.MONGO_URI = mongod.getUri("mediclarity_user_data");
  ({ default: connectDB } = await import("../../src/lib/db.ts"));
  ({ default: Report } = await import("../../src/models/report.ts"));
  ({ default: Appointment } = await import("../../src/models/appointment.ts"));
  ({ default: Medication } = await import("../../src/models/medication.ts"));
  ({ default: LabResult } = await import("../../src/models/labResult.ts"));
  ({ default: Subscription } = await import("../../src/models/subscription.ts"));
  await connectDB();
  setSession(USER);
});

after(async () => {
  await mongoose.connection.dropDatabase().catch(() => {});
  await mongoose.disconnect().catch(() => {});
  await mongod?.stop();
});

beforeEach(async () => {
  for (const model of [Report, Appointment, Medication, LabResult, Subscription]) {
    await model.deleteMany({});
  }
  await Subscription.create({
    userId: USER,
    plan: "pro",
    status: "active",
    currentPeriodEnd: new Date(Date.now() + 86_400_000),
  });
});

async function seedAppointments(count, startIndex = 0) {
  const rows = Array.from({ length: count }, (_, offset) => {
    const index = startIndex + offset;
    return {
      patientId: USER,
      providerId: `provider-${index}`,
      appointmentType: "consultation",
      date: `2026-${String((index % 12) + 1).padStart(2, "0")}-${String((index % 28) + 1).padStart(2, "0")}`,
      time: "09:00",
      reason: `reason ${index}`,
      status: ["scheduled", "attended", "cancelled", "completed"][index % 4],
    };
  });
  await Appointment.collection.insertMany(rows);
}

test("the payload stays bounded while the counters stay correct", async () => {
  const { GET } = await import("../../src/app/api/user-data/route.ts");
  await Report.collection.insertMany(
    Array.from({ length: 3 }, (_, index) => ({
      userId: USER,
      fileUrl: `https://example.invalid/${index}.pdf`,
      summary: "summary",
      ocr: "x",
      createdAt: new Date(Date.UTC(2026, 0, 1) + index * 86_400_000),
    })),
  );
  await seedAppointments(8);
  const small = await (await GET()).json();
  const smallBytes = JSON.stringify(small).length;

  // 400 more appointments, a fourth report: the history grows, the payload
  // must not (only the counters change).
  await seedAppointments(400, 8);
  const large = await (await GET()).json();
  const largeBytes = JSON.stringify(large).length;

  assert.equal("appointments" in large, false, "the full history is not returned");
  assert.ok(large.upcomingAppointments.length <= 5);
  assert.ok(
    largeBytes < smallBytes + 512,
    `payload grew with history: ${smallBytes} -> ${largeBytes} bytes`,
  );
  assert.equal(large.metrics.totalAppointments, 408);
  assert.equal(large.metrics.totalReports, 3);
  // The upcoming list is future, scheduled and sorted.
  const today = new Date().toISOString().split("T")[0];
  for (const appointment of large.upcomingAppointments) {
    assert.equal(appointment.status, "scheduled");
    assert.ok(appointment.date >= today);
  }
  const dates = large.upcomingAppointments.map((appointment) => appointment.date);
  assert.deepEqual(dates, [...dates].sort());
  // recentReports is excerpt-first (F-SU-166): legacy rows without a
  // persisted excerpt derive from summary; full summary never crosses.
  assert.ok(large.recentReports.length > 0);
  for (const report of large.recentReports) {
    assert.equal("summary" in report, false, "full summary must not cross in dashboard payload");
    assert.equal(report.summaryExcerpt, "summary");
  }
});

test("persisted summaryExcerpt is served as-is in recentReports", async () => {
  const { GET } = await import("../../src/app/api/user-data/route.ts");
  await Report.collection.insertOne({
    userId: USER,
    fileUrl: "https://example.invalid/newest.pdf",
    summary: "**Different** summary text that must not be re-read for the excerpt.",
    summaryExcerpt: "Stored excerpt text",
    ocr: "x",
    createdAt: new Date(Date.UTC(2027, 0, 1)),
  });
  const body = await (await GET()).json();
  assert.equal(body.recentReports[0].summaryExcerpt, "Stored excerpt text");
  assert.equal("summary" in body.recentReports[0], false);
});

test("an unauthenticated call is refused", async () => {
  setSession(null);
  const { GET } = await import("../../src/app/api/user-data/route.ts");
  assert.equal((await GET()).status, 401);
  setSession(USER);
});
