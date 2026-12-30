// API-level benchmarks against an in-memory MongoDB and the real handlers.
//
//   node --import ./tests/integration/register.mjs --experimental-strip-types \
//     tests/benchmarks/api.mjs
//
// Clerk is stubbed at the boundary (tests/integration/stubs). Numbers are
// wall-clock per call after warmup; compare runs by the us/op column.

import { performance } from "node:perf_hooks";
import { MongoMemoryServer } from "mongodb-memory-server";
import mongoose from "mongoose";
import { setSession } from "../integration/stubs/clerk-auth.mjs";

const mongod = await MongoMemoryServer.create();
process.env.MONGO_URI = mongod.getUri("mediclarity_bench");

const { default: connectDB } = await import("../../src/lib/db.ts");
const { default: Report } = await import("../../src/models/report.ts");
const { default: LabResult } = await import("../../src/models/labResult.ts");
const { default: Subscription } = await import("../../src/models/subscription.ts");
const { default: RetestReminder } = await import("../../src/models/retestReminder.ts");
const { getEntitlements } = await import("../../src/lib/entitlements.ts");
const { sweepRetestReminders } = await import("../../src/lib/retest-sweep.ts");
const { GET: labsGet } = await import("../../src/app/api/labs/route.ts");
const { GET: remindersGet } = await import("../../src/app/api/reminders/route.ts");
const { GET: settingsGet } = await import("../../src/app/api/settings/route.ts");
const { GET: userDataGet } = await import("../../src/app/api/user-data/route.ts");
const { GET: medsGet } = await import("../../src/app/api/meds/route.ts");
const { POST: reportsPost } = await import("../../src/app/api/reports/getReports/route.ts");

await connectDB();

const USER = "user_bench";
setSession(USER);
await Subscription.create({
  userId: USER,
  plan: "pro",
  status: "active",
  currentPeriodEnd: new Date(Date.now() + 86_400_000),
});
const report = await Report.create({
  userId: USER,
  fileUrl: "https://example.invalid/bench.pdf",
  summary: "bench",
  ocr: "x",
});
const names = ["HbA1c", "Glucose", "TSH", "Creatinine", "Vitamin D"];
await LabResult.insertMany(
  Array.from({ length: 500 }, (_, index) => ({
    userId: USER,
    reportId: report._id,
    test: names[index % 5],
    canonicalName: names[index % 5],
    value: 5 + (index % 50) / 10,
    unit: "%",
    ucumUnit: "%",
    refMin: 4,
    refMax: 5.6,
    flag: "normal",
    date: new Date(Date.UTC(2025, 0, 1) + (index % 400) * 86_400_000),
    source: "ocr",
    original: { test: names[index % 5], value: 5, unit: "%" },
    referenceRangeSource: "lab_provided",
    normalization: {
      version: "2026-10-15",
      aliasMatched: true,
      unitConverted: false,
      loincMapping: "curated_v1",
    },
  })),
);

// 200 reminders, each for its own user with one overdue report.
const sweepUsers = Array.from({ length: 200 }, (_, index) => `user_sweep_${index}`);
for (const userId of sweepUsers) {
  const userReport = await Report.create({
    userId,
    fileUrl: "https://example.invalid/sweep.pdf",
    summary: "sweep",
    ocr: "x",
  });
  await LabResult.create({
    userId,
    reportId: userReport._id,
    test: "HbA1c",
    canonicalName: "HbA1c",
    value: 7,
    unit: "%",
    ucumUnit: "%",
    flag: "high",
    date: new Date(Date.UTC(2025, 0, 1)),
    source: "ocr",
    original: { test: "HbA1c", value: 7, unit: "%" },
    referenceRangeSource: "not_provided",
    normalization: {
      version: "2026-10-15",
      aliasMatched: true,
      unitConverted: false,
      loincMapping: "curated_v1",
    },
  });
  await RetestReminder.create({
    userId,
    bundleId: "diabetes",
    analytes: ["HbA1c", "Glucose"],
    intervalMonths: 3,
  });
}

async function bench(name, fn, { iterations = 20, warmup = 3 } = {}) {
  for (let index = 0; index < warmup; index += 1) await fn();
  const start = performance.now();
  for (let index = 0; index < iterations; index += 1) await fn();
  const elapsed = performance.now() - start;
  return {
    name,
    iterations,
    elapsedMs: Number(elapsed.toFixed(1)),
    usPerOp: Number(((elapsed * 1000) / iterations).toFixed(1)),
  };
}

const results = [
  await bench("getEntitlements", () => getEntitlements(USER), { iterations: 200 }),
  await bench("GET /api/labs (500 rows)", () => labsGet(new Request("http://localhost/api/labs")), {
    iterations: 20,
  }),
  await bench("GET /api/reminders", () => remindersGet(), { iterations: 50 }),
  await bench("GET /api/settings", () => settingsGet(), { iterations: 100 }),
  await bench("GET /api/user-data", () => userDataGet(), { iterations: 50 }),
  await bench("GET /api/meds", () => medsGet(), { iterations: 100 }),
  await bench("POST /api/reports/getReports", () => reportsPost(), { iterations: 50 }),
  await bench(
    "sweep 200 reminders (all due)",
    async () => {
      // The sweep is once-per-due-day by design; reset so every iteration
      // measures the full path instead of skips.
      await RetestReminder.updateMany({}, { $set: { lastSentFor: null, pendingSend: null } });
      return sweepRetestReminders({
        now: new Date("2026-06-01T05:00:00.000Z"), // 10:30 IST
        transport: { send: async () => {} },
        resolveEmail: async () => "bench@example.test",
        secret: "s".repeat(32),
      });
    },
    { iterations: 5, warmup: 1 },
  ),
];

console.table(results);
await mongoose.disconnect();
await mongod.stop();
