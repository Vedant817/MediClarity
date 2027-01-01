// Large-history concurrent-load percentile profile (F-SU-181):
// p50/p95/p99 latency for getReports + getDashboardData at 1000
// reports / 5000 labs, sequential and 30-way concurrent, against
// in-memory Mongo with the real handlers.
//
//   npm run bench:percentiles
import { performance } from "node:perf_hooks";
import { MongoMemoryServer } from "mongodb-memory-server";
import mongoose from "mongoose";
import { setSession } from "../integration/stubs/clerk-auth.mjs";

const mongod = await MongoMemoryServer.create();
process.env.MONGO_URI = mongod.getUri("mediclarity_percentiles");

const { default: connectDB } = await import("../../src/lib/db.ts");
const { default: Report } = await import("../../src/models/report.ts");
const { default: LabResult } = await import("../../src/models/labResult.ts");
const { default: Appointment } = await import("../../src/models/appointment.ts");
const { default: Medication } = await import("../../src/models/medication.ts");
const { default: Subscription } = await import("../../src/models/subscription.ts");
const { getDashboardData } = await import("../../src/lib/dashboard-data.ts");
const { POST: reportsPost } = await import("../../src/app/api/reports/getReports/route.ts");
const { toPlainExcerpt } = await import("../../src/lib/summary-excerpt.ts");

await connectDB();
for (const m of [Report, LabResult, Appointment, Medication, Subscription]) await m.init();

const USER = "user_pct";
const SUMMARY =
  "**Hemoglobin** is 12.8 g/dL (printed range 13-17). **TSH** is within the printed range. ".repeat(
    30,
  );
const names = ["HbA1c", "Glucose", "TSH", "Creatinine", "Vitamin D", "Hemoglobin"];

await Subscription.create({
  userId: USER,
  plan: "pro",
  status: "active",
  currentPeriodEnd: new Date(Date.now() + 86_400_000),
});
const reports = await Report.insertMany(
  Array.from({ length: 1000 }, (_, i) => ({
    userId: USER,
    fileUrl: `https://example.invalid/${i}.pdf`,
    summary: SUMMARY,
    summaryExcerpt: toPlainExcerpt(SUMMARY),
    ocr: "x".repeat(4000),
    createdAt: new Date(Date.now() - i * 86_400_000),
    reportDate: new Date(Date.now() - i * 86_400_000),
  })),
);
await LabResult.insertMany(
  Array.from({ length: 5000 }, (_, i) => ({
    userId: USER,
    reportId: reports[i % 1000]._id,
    test: names[i % 6],
    canonicalName: names[i % 6],
    value: 5 + (i % 50) / 10,
    unit: "%",
    ucumUnit: "%",
    refMin: 4,
    refMax: 5.6,
    flag: i % 10 === 0 ? "high" : "normal",
    date: new Date(Date.now() - (i % 1000) * 86_400_000),
    source: "ocr",
    original: { test: names[i % 6], value: 5, unit: "%" },
    referenceRangeSource: "lab_provided",
    normalization: {
      version: "v",
      aliasMatched: true,
      unitConverted: false,
      loincMapping: "curated_v1",
    },
  })),
);
await Appointment.insertMany(
  Array.from({ length: 500 }, (_, i) => ({
    patientId: USER,
    providerId: `provider-${i % 10}`,
    appointmentType: "consultation",
    date: new Date(Date.now() + (i - 250) * 86_400_000).toISOString().slice(0, 10),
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
setSession(USER);

function pct(sorted, p) {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, idx)];
}
function summarize(label, samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  console.log(
    `${label}: n=${samples.length} p50=${Math.round(pct(sorted, 50))}ms p95=${Math.round(pct(sorted, 95))}ms p99=${Math.round(pct(sorted, 99))}ms max=${Math.round(sorted.at(-1))}ms mean=${Math.round(samples.reduce((s, x) => s + x, 0) / samples.length)}ms`,
  );
}

async function timed(fn) {
  const t0 = performance.now();
  await fn();
  return performance.now() - t0;
}

const getReports = async () => {
  const res = await reportsPost();
  await res.json();
};
const getDashboard = () => getDashboardData(USER);

// Warmup (indexes/JIT/one-time backfills).
for (let i = 0; i < 3; i += 1) {
  await getReports();
  await getDashboard();
}

const seqReports = [];
for (let i = 0; i < 30; i += 1) seqReports.push(await timed(getReports));
summarize("getReports sequential (1000 reports)", seqReports);

const seqDash = [];
for (let i = 0; i < 30; i += 1) seqDash.push(await timed(getDashboard));
summarize("getDashboardData sequential", seqDash);

async function concurrent(label, fn, n = 30) {
  const samples = await Promise.all(Array.from({ length: n }, () => timed(fn)));
  summarize(label, samples);
}
await concurrent("getReports concurrent x30", getReports);

const getReportsPaged = async () => {
  const res = await reportsPost(
    new Request("http://localhost/api/reports/getReports?limit=100", { method: "POST" }),
  );
  await res.json();
};
const pagedSeq = [];
for (let i = 0; i < 30; i += 1) pagedSeq.push(await timed(getReportsPaged));
summarize("getReports paginated sequential (limit=100 of 1000)", pagedSeq);
await concurrent("getReports paginated concurrent x30 (limit=100)", getReportsPaged);
await concurrent("getDashboardData concurrent x30", getDashboard);

// Mixed: dashboard + reports interleaved (dashboard page + reports tab).
const mixed = await Promise.all([
  ...Array.from({ length: 15 }, () => timed(getDashboard)),
  ...Array.from({ length: 15 }, () => timed(getReports)),
]);
summarize("mixed concurrent x30 (15+15)", mixed);

await mongoose.disconnect();
await mongod.stop();
