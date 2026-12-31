// Reports-list bench (perf objective, /dashboard/reports path):
// seeds 200 reports with realistic ~2.8KB markdown summaries, in two
// shapes — rows carrying a persisted summaryExcerpt (post-fix write
// path) and legacy rows without one (fallback path) — then times
// POST /api/reports/getReports for each, plus GET /api/user-data
// (the old plan-only fetch) for contrast.
//
//   node --import ./tests/integration/register.mjs --experimental-strip-types \
//     tests/benchmarks/reports-list.mjs
import { performance } from "node:perf_hooks";
import { MongoMemoryServer } from "mongodb-memory-server";
import mongoose from "mongoose";
import { setSession } from "../integration/stubs/clerk-auth.mjs";

const mongod = await MongoMemoryServer.create();
process.env.MONGO_URI = mongod.getUri("mediclarity_bench_reports");

const { default: connectDB } = await import("../../src/lib/db.ts");
const { default: Report } = await import("../../src/models/report.ts");
const { default: Subscription } = await import("../../src/models/subscription.ts");
const { toPlainExcerpt } = await import("../../src/lib/summary-excerpt.ts");
const { POST: reportsPost } = await import("../../src/app/api/reports/getReports/route.ts");
const { GET: userDataGet } = await import("../../src/app/api/user-data/route.ts");

await connectDB();

const SUMMARY =
  "**Hemoglobin** is 12.8 g/dL (printed range 13-17). **TSH** is within the printed range. ".repeat(
    30,
  );
const EXCERPT = toPlainExcerpt(SUMMARY);

async function seed(userId, withExcerpt) {
  await Subscription.create({
    userId,
    plan: "pro",
    status: "active",
    currentPeriodEnd: new Date(Date.now() + 86_400_000),
  });
  await Report.insertMany(
    Array.from({ length: 200 }, (_, i) => ({
      userId,
      fileUrl: `https://example.invalid/${userId}/${i}.pdf`,
      summary: SUMMARY,
      ...(withExcerpt ? { summaryExcerpt: EXCERPT } : {}),
      ocr: "x".repeat(4000),
      createdAt: new Date(Date.now() - i * 86_400_000),
    })),
  );
}

await seed("user_bench_excerpt", true);
await seed("user_bench_legacy", false);

async function bench(name, fn, { iterations = 30, warmup = 3 } = {}) {
  let bytes = 0;
  for (let i = 0; i < warmup; i += 1) bytes = await fn();
  const start = performance.now();
  for (let i = 0; i < iterations; i += 1) bytes = await fn();
  const elapsed = performance.now() - start;
  return {
    name,
    iterations,
    elapsedMs: Number(elapsed.toFixed(1)),
    usPerOp: Number(((elapsed * 1000) / iterations).toFixed(1)),
    payloadBytes: bytes,
  };
}

async function reportsBytes(userId) {
  setSession(userId);
  const res = await reportsPost();
  const text = JSON.stringify(await res.json());
  return text.length;
}

async function userDataBytes(userId) {
  setSession(userId);
  const res = await userDataGet();
  const text = JSON.stringify(await res.json());
  return text.length;
}

const results = [
  await bench("getReports excerpt rows (200)", () => reportsBytes("user_bench_excerpt")),
  await bench("getReports legacy rows (200)", () => reportsBytes("user_bench_legacy")),
  await bench("GET /api/user-data (plan-only use)", () => userDataBytes("user_bench_excerpt")),
];

console.table(results);
await mongoose.disconnect();
await mongod.stop();
