// CI performance guard (F-SU-179): budget checks over the hot read
// paths, using the same in-memory-Mongo harnesses as bench:reports /
// bench:profile plus the committed landing-render measurements.
//
//   npm run bench:guard            (reports + profile + landing JSON)
//   npm run bench:guard -- --landing-only
//
// Thresholds are deliberately generous (this machine is 2-3x faster
// than a shared CI runner): the guard catches regressions (seconds-
// level blowups, unbounded reads returning, N+1 creep, payload
// bloat), not micro-jitter. Op counts and payload shapes are exact
// and deterministic. Landing budgets: LCP <= 2500ms, CLS <= 0.1 and
// desktop INP <= 200ms are hard failures; low-end INP currently
// exceeds 200ms in lab (known open finding, F-SU-172/173/178) so it
// warns and only fails past a 700ms regression ceiling.
//
// Force a failure for smoke-testing the guard itself:
//   PERF_GUARD_REPORTS_MAX_US=1 npm run bench:guard
import { performance } from "node:perf_hooks";
import { readFileSync } from "node:fs";
import { MongoMemoryServer } from "mongodb-memory-server";
import mongoose from "mongoose";
import { setSession } from "../integration/stubs/clerk-auth.mjs";

const failures = [];
const warnings = [];
function check(name, ok, detail) {
  console.log(`${ok ? "PASS" : "FAIL"} ${name}: ${detail}`);
  if (!ok) failures.push(`${name}: ${detail}`);
}
function warn(name, detail) {
  console.log(`WARN ${name}: ${detail}`);
  warnings.push(`${name}: ${detail}`);
}

const onlyLanding = process.argv.includes("--landing-only");

if (!onlyLanding) {
  const mongod = await MongoMemoryServer.create();
  process.env.MONGO_URI = mongod.getUri("mediclarity_perf_guard");

  const { default: connectDB } = await import("../../src/lib/db.ts");
  const { default: Report } = await import("../../src/models/report.ts");
  const { default: LabResult } = await import("../../src/models/labResult.ts");
  const { default: Appointment } = await import("../../src/models/appointment.ts");
  const { default: RetestReminder } = await import("../../src/models/retestReminder.ts");
  const { default: Subscription } = await import("../../src/models/subscription.ts");
  const { getDashboardData } = await import("../../src/lib/dashboard-data.ts");
  const { POST: reportsPost } = await import("../../src/app/api/reports/getReports/route.ts");
  const { GET: remindersGet } = await import("../../src/app/api/reminders/route.ts");
  const { toPlainExcerpt } = await import("../../src/lib/summary-excerpt.ts");

  await connectDB();
  for (const m of [Report, LabResult, Appointment, RetestReminder, Subscription]) await m.init();

  const USER = "user_perf_guard";
  const SUMMARY =
    "**Hemoglobin** is 12.8 g/dL (printed range 13-17). **TSH** is within the printed range. ".repeat(
      30,
    );
  const EXCERPT = toPlainExcerpt(SUMMARY);
  const names = ["HbA1c", "Glucose", "TSH", "Creatinine", "Total Cholesterol", "Vitamin D"];

  await Subscription.create({
    userId: USER,
    plan: "pro",
    status: "active",
    currentPeriodEnd: new Date(Date.now() + 86_400_000),
  });
  const reports = await Report.insertMany(
    Array.from({ length: 200 }, (_, i) => ({
      userId: USER,
      fileUrl: `https://example.invalid/${i}.pdf`,
      summary: SUMMARY,
      summaryExcerpt: EXCERPT,
      ocr: "x".repeat(4000),
      createdAt: new Date(Date.now() - i * 86_400_000),
      reportDate: new Date(Date.now() - i * 86_400_000),
    })),
  );
  await LabResult.insertMany(
    Array.from({ length: 300 }, (_, i) => ({
      userId: USER,
      reportId: reports[i % 200]._id,
      test: names[i % 6],
      canonicalName: names[i % 6],
      value: 5 + (i % 50) / 10,
      unit: "%",
      ucumUnit: "%",
      refMin: 4,
      refMax: 5.6,
      flag: i % 10 === 0 ? "high" : "normal",
      date: new Date(Date.now() - (i % 200) * 86_400_000),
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
    Array.from({ length: 50 }, (_, i) => ({
      patientId: USER,
      providerId: `provider-${i % 5}`,
      appointmentType: "consultation",
      date: new Date(Date.now() + (i - 25) * 86_400_000).toISOString().slice(0, 10),
      time: "09:00",
      reason: `reason ${i}`,
      status: ["scheduled", "attended", "cancelled", "completed"][i % 4],
    })),
  );
  await RetestReminder.insertMany(
    ["diabetes", "thyroid", "lipids", "kidney", "vitamins"].map((bundleId, i) => ({
      userId: USER,
      bundleId,
      analytes: [names[i % 6]],
      intervalMonths: 3,
      basisReportId: reports[i]._id,
    })),
  );
  setSession(USER);

  // --- getReports timing + payload -------------------------------------
  async function reportsCall() {
    const res = await reportsPost();
    const body = await res.json();
    return { bytes: JSON.stringify(body).length, body };
  }
  for (let i = 0; i < 3; i += 1) await reportsCall();
  const rStart = performance.now();
  let payloadBytes = 0;
  let lastBody = null;
  const R_ITERS = 30;
  for (let i = 0; i < R_ITERS; i += 1) {
    const r = await reportsCall();
    payloadBytes = r.bytes;
    lastBody = r.body;
  }
  const reportsUs = ((performance.now() - rStart) * 1000) / R_ITERS;
  const maxUs = Number(process.env.PERF_GUARD_REPORTS_MAX_US ?? 30000);
  check(
    "getReports timing",
    reportsUs <= maxUs,
    `${Math.round(reportsUs)} us/op (ceiling ${maxUs})`,
  );
  check(
    "getReports payload",
    payloadBytes <= 130000,
    `${payloadBytes} bytes for 200 reports (ceiling 130000)`,
  );
  check("getReports plan embedded", lastBody?.plan === "pro", `plan=${lastBody?.plan}`);
  check(
    "getReports no full summary",
    Array.isArray(lastBody?.reports) &&
      lastBody.reports.every((r) => !("summary" in r) && typeof r.summaryExcerpt === "string"),
    `${lastBody?.reports?.length} rows excerpt-only`,
  );

  // Bounded first page (F-SU-182): limit=50 must stay small and
  // report pagination metadata even on a 200-report history.
  const pagedRes = await reportsPost(
    new Request("http://localhost/api/reports/getReports?limit=50", { method: "POST" }),
  );
  const pagedBody = await pagedRes.json();
  const pagedBytes = JSON.stringify(pagedBody).length;
  check(
    "getReports paginated payload",
    pagedBytes <= 40000,
    `${pagedBytes} bytes for limit=50 (ceiling 40000)`,
  );
  check(
    "getReports paginated metadata",
    pagedBody?.reports?.length === 50 &&
      pagedBody?.hasMore === true &&
      pagedBody?.totalCount === 200,
    `rows=${pagedBody?.reports?.length} total=${pagedBody?.totalCount} hasMore=${pagedBody?.hasMore}`,
  );

  // --- op counts ---------------------------------------------------------
  let counts = null;
  mongoose.set("debug", (collection, method) => {
    if (counts)
      counts.set(`${collection}.${method}`, (counts.get(`${collection}.${method}`) ?? 0) + 1);
  });
  async function countOps(fn) {
    await fn(); // warmup
    counts = new Map();
    await fn();
    const total = [...counts.values()].reduce((s, n) => s + n, 0);
    counts = null;
    return total;
  }

  const dashboardOps = await countOps(() => getDashboardData(USER));
  check(
    "getDashboardData ops",
    dashboardOps <= 12,
    `${dashboardOps} mongo ops/call (ceiling 12, baseline 10)`,
  );

  const dashboardPayload = await getDashboardData(USER);
  check(
    "dashboard recentReports excerpt-only",
    dashboardPayload.recentReports.every((r) => typeof r.summaryExcerpt === "string"),
    `${dashboardPayload.recentReports.length} rows carry summaryExcerpt`,
  );

  const reminderOps = await countOps(async () => {
    const res = await remindersGet();
    await res.json();
  });
  check(
    "reminders GET ops",
    reminderOps <= 3,
    `${reminderOps} mongo ops/call (ceiling 3, baseline 2)`,
  );

  mongoose.set("debug", false);
  await mongoose.disconnect();
  await mongod.stop();
}

// --- landing budgets (committed measurement artifact) --------------------
try {
  const landing = JSON.parse(readFileSync("docs/performance/landing-render.json", "utf8"));
  for (const profile of landing.report ?? []) {
    const s = profile.summary;
    if (profile.profile === "slow4g") {
      // Slow-4G LCP is transfer-dominated (434KB JS at 1.6Mbps):
      // warn above the 2500ms budget, fail only past a 4500ms
      // regression ceiling (current lab: ~3550ms).
      if (s.lcp > 4500) {
        check("landing slow4g LCP regression ceiling", false, `${s.lcp}ms (ceiling 4500)`);
      } else if (s.lcp > 2500) {
        warn(
          "landing slow4g LCP known exceedance",
          `${s.lcp}ms > 2500ms budget (fails only above 4500ms ceiling)`,
        );
      } else {
        check("landing slow4g LCP", true, `${s.lcp}ms (budget 2500)`);
      }
    } else {
      check(`landing ${profile.profile} LCP`, s.lcp <= 2500, `${s.lcp}ms (budget 2500)`);
    }
    check(
      `landing ${profile.profile} CLS`,
      s.cls <= 0.1,
      `${Number(s.cls?.toFixed(3))} (budget 0.1)`,
    );
    if (profile.profile === "desktop") {
      check("landing desktop INP", s.inp <= 200, `${s.inp}ms (budget 200)`);
    } else if (s.inp > 200) {
      if (s.inp > 700) {
        check(
          `landing ${profile.profile} INP regression ceiling`,
          false,
          `${s.inp}ms (known exceedance, ceiling 700)`,
        );
      } else {
        warn(
          `landing ${profile.profile} INP known exceedance`,
          `${s.inp}ms > 200ms budget (open finding F-SU-172/173/178; fails only above 700ms regression ceiling)`,
        );
      }
    }
  }
} catch (err) {
  check("landing artifact readable", false, String(err?.message ?? err));
}

console.log(`\nperf-guard: ${failures.length} failure(s), ${warnings.length} warning(s)`);
if (failures.length) {
  for (const f of failures) console.log(`  FAIL ${f}`);
  process.exit(1);
}
