// Reports LIST payload carries excerpts, not full summaries (measured
// -78% bytes on a 20-report seed, 2026-12-25). Full text stays on the
// detail route. This pins the wire shape so a future field addition
// cannot silently re-bloat the list response.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { MongoMemoryServer } from "mongodb-memory-server";
import mongoose from "mongoose";
import { setSession } from "./stubs/clerk-auth.mjs";

const USER = "user_list_payload";
let mongod, connectDB, Report;

before(async () => {
  mongod = await MongoMemoryServer.create();
  process.env.MONGO_URI = mongod.getUri("mediclarity_list_payload");
  ({ default: connectDB } = await import("../../src/lib/db.ts"));
  ({ default: Report } = await import("../../src/models/report.ts"));
  await connectDB();
  setSession(USER);
  const summary = "**Hemoglobin** is 12.8 g/dL (printed range 13-17). ".repeat(30);
  await Report.insertMany(
    Array.from({ length: 3 }, (_, i) => ({
      userId: USER,
      fileUrl: `https://example.invalid/${i}.pdf`,
      summary,
      ocr: "x".repeat(4000),
      createdAt: new Date(Date.now() - i * 86400000),
    })),
  );
});

after(async () => {
  await mongoose.disconnect().catch(() => {});
  await mongod?.stop();
});

test("list response has summaryExcerpt and no full summary", async () => {
  const { POST } = await import("../../src/app/api/reports/getReports/route.ts");
  const res = await POST();
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.reports.length, 3);
  for (const report of body.reports) {
    assert.equal("summary" in report, false, "full summary must not cross in list payloads");
    assert.equal(typeof report.summaryExcerpt, "string");
    assert.ok(report.summaryExcerpt.length <= 220);
    assert.match(report.summaryExcerpt, /Hemoglobin/);
    // List fields the page needs are still present.
    assert.ok(report._id);
    assert.ok(report.fileUrl);
    assert.ok(report.createdAt);
    assert.equal("ocr" in report, false, "OCR text never belonged in list payloads");
  }
});

test("persisted summaryExcerpt is served as-is and plan rides the list response", async () => {
  // Perf path: rows written by ingest/import carry summaryExcerpt;
  // the list must serve it verbatim (not re-derive from summary,
  // whose prefix deliberately differs here).
  await Report.create({
    userId: USER,
    fileUrl: "https://example.invalid/newest.pdf",
    summary: "**Different** summary text that must not be re-read for the excerpt.",
    summaryExcerpt: "Stored excerpt text",
    ocr: "x",
  });
  const { POST } = await import("../../src/app/api/reports/getReports/route.ts");
  const res = await POST();
  assert.equal(res.status, 200);
  const body = await res.json();
  const newest = body.reports.find((r) => r.fileUrl.includes("newest"));
  assert.equal(newest.summaryExcerpt, "Stored excerpt text");
  // No Subscription row in this suite -> free plan, embedded so the
  // reports page needs no separate /api/user-data fetch.
  assert.equal(body.plan, "free");
});

test("cursor pagination pages without overlap and reports totals (F-SU-182)", async () => {
  const { POST } = await import("../../src/app/api/reports/getReports/route.ts");
  const page = async (qs) => {
    const res = await POST(
      new Request(`http://localhost/api/reports/getReports${qs}`, { method: "POST" }),
    );
    return { status: res.status, body: await res.json() };
  };

  const first = await page("?limit=2");
  assert.equal(first.status, 200);
  assert.equal(first.body.reports.length, 2);
  assert.equal(first.body.hasMore, true);
  assert.equal(typeof first.body.nextCursor, "string");
  assert.equal(first.body.totalCount, 4, "3 seeded + 1 from previous test");

  const second = await page(`?limit=2&cursor=${encodeURIComponent(first.body.nextCursor)}`);
  assert.equal(second.status, 200);
  assert.equal(second.body.reports.length, 2);
  assert.equal(second.body.hasMore, false);
  assert.equal(second.body.nextCursor, null);

  const ids = [...first.body.reports, ...second.body.reports].map((r) => String(r._id));
  assert.equal(new Set(ids).size, 4, "pages disjoint and complete");

  const bad = await page("?limit=2&cursor=not-a-cursor");
  assert.equal(bad.status, 400);
  assert.equal(bad.body.code, "INVALID_CURSOR");
});
