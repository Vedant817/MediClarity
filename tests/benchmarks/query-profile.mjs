// Query-count + explain-plan profile for the hot read flows
// (perf objective): getDashboardData, trends labs list, chat/voice
// patient context, share list, reminders list. Counts Mongo ops via
// mongoose debug and reports winning-plan stage + docsExamined for
// the dashboard/trends query shapes against a seeded in-memory Mongo.
//
//   npm run bench:profile
//
// Seed: 500 reports, 3000 labs (~10% abnormal), 400 appointments,
// 100 medications, corrections, 30 reminders, 5 shares for USER.
import { performance } from "node:perf_hooks";
import { MongoMemoryServer } from "mongodb-memory-server";
import mongoose from "mongoose";
import { createHash } from "node:crypto";
import { setSession } from "../integration/stubs/clerk-auth.mjs";

const mongod = await MongoMemoryServer.create();
process.env.MONGO_URI = mongod.getUri("mediclarity_query_profile");

const { default: connectDB } = await import("../../src/lib/db.ts");
const { default: Report } = await import("../../src/models/report.ts");
const { default: LabResult } = await import("../../src/models/labResult.ts");
const { default: Appointment } = await import("../../src/models/appointment.ts");
const { default: Medication } = await import("../../src/models/medication.ts");
const { default: LabCorrection } = await import("../../src/models/labCorrection.ts");
const { default: RetestReminder } = await import("../../src/models/retestReminder.ts");
const { default: VaultShare } = await import("../../src/models/vaultShare.ts");
const { default: Subscription } = await import("../../src/models/subscription.ts");
const { getDashboardData } = await import("../../src/lib/dashboard-data.ts");
const { getPatientVoiceContext } = await import("../../src/lib/patient-context.ts");
const { GET: labsGet } = await import("../../src/app/api/labs/route.ts");
const { GET: remindersGet } = await import("../../src/app/api/reminders/route.ts");
const { GET: shareGet } = await import("../../src/app/api/share/route.ts");
const { toPlainExcerpt } = await import("../../src/lib/summary-excerpt.ts");

await connectDB();
for (const m of [
  Report,
  LabResult,
  Appointment,
  Medication,
  LabCorrection,
  RetestReminder,
  VaultShare,
  Subscription,
]) {
  await m.init();
}

const USER = "user_qprofile";
const SUMMARY =
  "**Hemoglobin** is 12.8 g/dL (printed range 13-17). **TSH** is within the printed range. ".repeat(
    30,
  );
const EXCERPT = toPlainExcerpt(SUMMARY);
const names = ["HbA1c", "Glucose", "TSH", "Creatinine", "Vitamin D", "Hemoglobin"];

await Subscription.create({
  userId: USER,
  plan: "pro",
  status: "active",
  currentPeriodEnd: new Date(Date.now() + 86_400_000),
});

const reports = await Report.insertMany(
  Array.from({ length: 500 }, (_, i) => ({
    userId: USER,
    fileUrl: `https://example.invalid/${i}.pdf`,
    summary: SUMMARY,
    summaryExcerpt: EXCERPT,
    ocr: "x".repeat(4000),
    createdAt: new Date(Date.now() - i * 86_400_000),
    reportDate: new Date(Date.now() - i * 86_400_000),
  })),
);
const abnormalIds = [];
await LabResult.insertMany(
  Array.from({ length: 3000 }, (_, i) => {
    const abnormal = i % 10 === 0;
    return {
      userId: USER,
      reportId: reports[i % 500]._id,
      test: names[i % 6],
      canonicalName: names[i % 6],
      value: 5 + (i % 50) / 10,
      unit: "%",
      ucumUnit: "%",
      refMin: 4,
      refMax: 5.6,
      flag: abnormal ? "high" : "normal",
      date: new Date(Date.now() - (i % 700) * 86_400_000),
      source: "ocr",
      original: { test: names[i % 6], value: 5, unit: "%" },
      referenceRangeSource: "lab_provided",
      normalization: {
        version: "v",
        aliasMatched: true,
        unitConverted: false,
        loincMapping: "curated_v1",
      },
    };
  }),
);
const abnormalLabs = await LabResult.find({ userId: USER, flag: "high" }).limit(50).lean();
for (const l of abnormalLabs.slice(0, 20)) abnormalIds.push(l._id);
await LabCorrection.insertMany(
  abnormalIds.map((labResultId, i) => ({
    userId: USER,
    reportId: reports[0]._id,
    labResultId,
    before: { value: 1, unit: "%" },
    after: { value: 2, unit: "%" },
    operationKey: `op-qprofile-${i}`,
    state: "committed",
  })),
);

await Appointment.insertMany(
  Array.from({ length: 400 }, (_, i) => ({
    patientId: USER,
    providerId: `provider-${i % 10}`,
    appointmentType: "consultation",
    date: new Date(Date.now() + (i - 200) * 86_400_000).toISOString().slice(0, 10),
    time: "09:00",
    reason: `reason ${i}`,
    status: ["scheduled", "attended", "cancelled", "completed"][i % 4],
  })),
);
await Medication.insertMany(
  Array.from({ length: 100 }, (_, i) => ({
    userId: USER,
    name: `Drug ${i}`,
    source: "manual",
    status: i < 60 ? "active" : "stopped",
  })),
);
// RetestReminder is unique per (user, profile, bundle) — seed one per bundle.
await RetestReminder.insertMany(
  ["diabetes", "thyroid", "lipids", "kidney", "vitamins"].map((bundleId, i) => ({
    userId: USER,
    bundleId,
    analytes: [names[i % 6]],
    intervalMonths: 3,
    basisReportId: reports[i]._id,
  })),
);
await VaultShare.insertMany(
  Array.from({ length: 5 }, (_, i) => ({
    ownerId: USER,
    reportId: reports[i]._id,
    tokenHash: createHash("sha256").update(`token-${i}`).digest("hex"),
    expiresAt: new Date(Date.now() + 86_400_000),
    createdAt: new Date(),
  })),
);

setSession(USER);

// ---- query counting -------------------------------------------------------
let counts = null;
mongoose.set("debug", (collection, method) => {
  if (counts)
    counts.set(`${collection}.${method}`, (counts.get(`${collection}.${method}`) ?? 0) + 1);
});

async function profile(name, fn, iterations = 10) {
  for (let i = 0; i < 3; i += 1) await fn(); // warmup (incl. any one-time backfill)
  counts = new Map();
  await fn();
  const single = [...counts.entries()];
  const total = single.reduce((s, [, n]) => s + n, 0);
  counts = null;
  const start = performance.now();
  for (let i = 0; i < iterations; i += 1) await fn();
  const usPerOp = ((performance.now() - start) * 1000) / iterations;
  console.log(`\n== ${name}: ${usPerOp.toFixed(0)} us/op, ${total} mongo ops/call`);
  for (const [op, n] of single.sort((a, b) => b[1] - a[1])) console.log(`   ${n}x ${op}`);
  return { name, usPerOp: Math.round(usPerOp), ops: total };
}

const results = [];
results.push(await profile("getDashboardData", () => getDashboardData(USER)));
let labsPayloadBytes = 0;
results.push(
  await profile("GET /api/labs (trends, 500 rows)", async () => {
    const res = await labsGet(new Request("http://localhost/api/labs?limit=500"));
    labsPayloadBytes = (await res.text()).length;
  }),
);
console.log(`labs payloadBytes=${labsPayloadBytes}`);
results.push(await profile("getPatientVoiceContext", () => getPatientVoiceContext(USER)));
results.push(
  await profile("GET /api/reminders", async () => {
    const res = await remindersGet();
    await res.json();
  }),
);
results.push(
  await profile("GET /api/share (list)", async () => {
    const res = await shareGet();
    await res.json();
  }),
);
mongoose.set("debug", false);

// ---- explain plans ---------------------------------------------------------
function summarizePlan(label, explain) {
  const stats = explain.executionStats ?? explain;
  const stages = explain.queryPlanner?.winningPlan ?? explain;
  const walk = (node, out) => {
    if (!node || typeof node !== "object") return;
    if (node.stage) out.push(node.stage);
    for (const key of ["inputStage", "inputStages"]) {
      const v = node[key];
      if (Array.isArray(v)) v.forEach((c) => walk(c, out));
      else if (v) walk(v, out);
    }
  };
  const found = [];
  walk(stages, found);
  console.log(
    `${label}: stages=${found.join(">")} docsExamined=${stats.totalDocsExamined ?? "?"} keysExamined=${stats.totalKeysExamined ?? "?"} nReturned=${stats.nReturned ?? "?"}`,
  );
}

console.log("\n== explain plans (executionStats) ==");
const monthStart = new Date();
monthStart.setUTCDate(1);
monthStart.setUTCHours(0, 0, 0, 0);
summarizePlan(
  "reports recent5 (excerpt sort)",
  await Report.find({ userId: USER })
    .select({ summaryExcerpt: 1, createdAt: 1, reportDate: 1 })
    .sort({ createdAt: -1 })
    .limit(5)
    .explain("executionStats"),
);
summarizePlan(
  "reports count month",
  await Report.find({ userId: USER, createdAt: { $gte: monthStart } }).explain("executionStats"),
);
summarizePlan(
  "labs abnormal latest3",
  await LabResult.find({ userId: USER, flag: { $in: ["high", "low"] } })
    .select({ canonicalName: 1, value: 1, flag: 1, date: 1 })
    .sort({ date: -1 })
    .limit(3)
    .explain("executionStats"),
);
summarizePlan(
  "labs abnormal count",
  await LabResult.find({ userId: USER, flag: { $in: ["high", "low"] } }).explain("executionStats"),
);
summarizePlan(
  "appointments by status aggregate",
  await Appointment.aggregate([
    { $match: { patientId: USER } },
    { $group: { _id: "$status", count: { $sum: 1 } } },
  ]).explain("executionStats"),
);
summarizePlan(
  "corrections by lab aggregate",
  await LabCorrection.aggregate([
    {
      $match: {
        state: { $ne: "pending" },
        userId: USER,
        labResultId: { $in: abnormalIds.slice(0, 3) },
      },
    },
    { $group: { _id: "$labResultId", count: { $sum: 1 } } },
  ]).explain("executionStats"),
);
summarizePlan(
  "meds active count",
  await Medication.find({ userId: USER, status: "active" }).explain("executionStats"),
);
summarizePlan(
  "trends labs by test+date",
  await LabResult.find({ userId: USER })
    .select({ canonicalName: 1, value: 1, date: 1 })
    .sort({ canonicalName: 1, date: -1 })
    .limit(500)
    .explain("executionStats"),
);

console.table(results);
await mongoose.disconnect();
await mongod.stop();
