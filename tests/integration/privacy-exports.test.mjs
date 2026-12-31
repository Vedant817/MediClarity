// D02–D05 (reliability plan §5.5): retention preview mirrors the
// sweep definition, exports carry a verifiable manifest with a
// resumable reports cursor, deletion receipts are durable, and the
// activity view is owner-scoped with hash material stripped.
import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { MongoMemoryServer } from "mongodb-memory-server";
import mongoose from "mongoose";
import { setSession } from "./stubs/clerk-auth.mjs";

const USER = "user_privacy_exports";

let mongod;
let connectDB;
let Report;
let DeletionReceipt;

before(async () => {
  mongod = await MongoMemoryServer.create();
  process.env.MONGO_URI = mongod.getUri("mediclarity_privacy_exports");
  ({ default: connectDB } = await import("../../src/lib/db.ts"));
  ({ default: Report } = await import("../../src/models/report.ts"));
  ({ default: DeletionReceipt } = await import("../../src/models/deletionReceipt.ts"));
  await connectDB();
  setSession(USER);
});

after(async () => {
  await mongoose.connection.dropDatabase().catch(() => {});
  await mongoose.disconnect().catch(() => {});
  await mongod?.stop();
});

beforeEach(async () => {
  await Report.deleteMany({});
  await DeletionReceipt.deleteMany({});
});

function reportDoc(overrides = {}) {
  return {
    userId: USER,
    fileUrl: "https://example.invalid/r.pdf",
    summary: "s",
    ocr: "x",
    ...overrides,
  };
}

describe("retention preview (D02)", () => {
  test("mirrors the sweep definition: report-date and upload-fallback bases, fenced excluded", async () => {
    await Report.create(reportDoc({ reportDate: new Date("2026-01-01T00:00:00.000Z") }));
    await Report.create(reportDoc({ createdAt: new Date("2026-01-01T00:00:00.000Z") }));
    await Report.create(reportDoc({ reportDate: new Date("2026-12-01T00:00:00.000Z") }));
    await Report.create(
      reportDoc({
        reportDate: new Date("2026-01-01T00:00:00.000Z"),
        deletedAt: new Date(),
      }),
    );
    const { GET } = await import("../../src/app/api/reports/retention-preview/route.ts");
    const res = await GET(new Request("http://localhost/api/reports/retention-preview?months=3"));
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.months, 3);
    assert.equal(body.total, 2);
    assert.deepEqual(body.upcoming.map((u) => u.basis).sort(), ["report", "upload"]);
    const bad = await GET(new Request("http://localhost/api/reports/retention-preview?months=0"));
    assert.equal(bad.status, 400);
  });
});

describe("export manifest + resume cursor (D04)", () => {
  test("manifest carries section checksums; cursor resumes the reports page", async () => {
    const docs = Array.from({ length: 1005 }, (_, i) =>
      reportDoc({ createdAt: new Date(Date.UTC(2026, 0, 1) + i * 1000) }),
    );
    await Report.insertMany(docs);
    const { GET } = await import("../../src/app/api/account/export/route.ts");
    const page1Res = await GET(new Request("http://localhost/api/account/export"));
    assert.equal(page1Res.status, 200);
    const page1 = await page1Res.json();
    assert.equal(page1.reports.length, 1000);
    assert.ok(page1.nextCursor);
    assert.equal(page1.manifest.sections.reports.count, 1000);
    assert.match(page1.manifest.sections.reports.sha256, /^[0-9a-f]{64}$/);
    assert.equal(page1.manifest.originals.included, false);

    const page2Res = await GET(
      new Request(`http://localhost/api/account/export?cursor=${page1.nextCursor}`),
    );
    assert.equal(page2Res.status, 200);
    const page2 = await page2Res.json();
    assert.equal(page2.reports.length, 5);
    assert.equal(page2.nextCursor, null);
    const overlap = page1.reports.filter((r) => page2.reports.some((x) => x._id === r._id));
    assert.equal(overlap.length, 0);

    const bad = await GET(new Request("http://localhost/api/account/export?cursor=nope"));
    assert.equal(bad.status, 400);
  });
});

describe("deletion receipt + activity (D05/D03)", () => {
  test("receipt round-trips for the owner only", async () => {
    await DeletionReceipt.create({
      userId: USER,
      status: "partial",
      failures: ["storage:abc"],
      storageFailures: 1,
      clerkDeleted: true,
      deletedCounts: { reports: 2 },
    });
    const { GET } = await import("../../src/app/api/account/deletion-receipt/route.ts");
    const res = await GET();
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.receipt.status, "partial");
    assert.deepEqual(body.receipt.failures, ["storage:abc"]);

    setSession("user_someone_else");
    assert.equal((await GET()).status, 404);
    setSession(USER);
  });

  test("activity returns newest-first owner events without hash material, paged by seq", async () => {
    const { appendAuditEvent } = await import("../../src/lib/audit-log.ts");
    await appendAuditEvent({
      scope: USER,
      actorId: USER,
      action: "view",
      resourceType: "report",
      resourceId: "r1",
      metadata: { via: "test" },
    });
    await appendAuditEvent({
      scope: USER,
      actorId: USER,
      action: "share",
      resourceType: "share",
      resourceId: "s1",
    });
    const { GET } = await import("../../src/app/api/account/activity/route.ts");
    const page1 = await (
      await GET(new Request("http://localhost/api/account/activity?limit=1"))
    ).json();
    assert.equal(page1.events.length, 1);
    assert.equal(page1.events[0].action, "share");
    assert.ok(!("ipHash" in page1.events[0]));
    assert.ok(!("hash" in page1.events[0]));
    assert.ok(page1.nextBeforeSeq);

    const page2 = await (
      await GET(
        new Request(
          `http://localhost/api/account/activity?limit=1&beforeSeq=${page1.nextBeforeSeq}`,
        ),
      )
    ).json();
    assert.equal(page2.events[0].action, "view");

    const bad = await GET(new Request("http://localhost/api/account/activity?beforeSeq=abc"));
    assert.equal(bad.status, 400);
  });
});
