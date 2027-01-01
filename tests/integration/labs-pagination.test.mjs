// T01 (reliability plan §5.2): /api/labs paginates with a stable
// keyset cursor — equal dates resolve by _id, and following
// nextCursor enumerates every row exactly once, past the old
// single 500-row truncation.
import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { MongoMemoryServer } from "mongodb-memory-server";
import mongoose from "mongoose";
import { setSession } from "./stubs/clerk-auth.mjs";

const USER = "user_pagination";

let mongod;
let connectDB;
let Report;
let LabResult;
let Subscription;
let reportId;

before(async () => {
  mongod = await MongoMemoryServer.create();
  process.env.MONGO_URI = mongod.getUri("mediclarity_pagination");
  ({ default: connectDB } = await import("../../src/lib/db.ts"));
  ({ default: Report } = await import("../../src/models/report.ts"));
  ({ default: LabResult } = await import("../../src/models/labResult.ts"));
  ({ default: Subscription } = await import("../../src/models/subscription.ts"));
  await connectDB();
  setSession(USER);
  await Subscription.create({
    userId: USER,
    plan: "pro",
    status: "active",
    currentPeriodEnd: new Date(Date.now() + 86_400_000),
  });
});

after(async () => {
  await mongoose.connection.dropDatabase().catch(() => {});
  await mongoose.disconnect().catch(() => {});
  await mongod?.stop();
});

beforeEach(async () => {
  await LabResult.deleteMany({});
  await Report.deleteMany({});
  const report = await Report.create({
    userId: USER,
    fileUrl: "https://example.invalid/pagination.pdf",
    summary: "pagination report",
    ocr: "x",
  });
  reportId = report._id;
});

function rowDoc(overrides = {}) {
  return {
    userId: USER,
    reportId,
    test: "Glucose",
    canonicalName: "Glucose",
    value: 95,
    unit: "mg/dL",
    ucumUnit: "mg/dL",
    refMin: 70,
    refMax: 100,
    flag: "normal",
    date: new Date("2026-01-05T00:00:00.000Z"),
    source: "ocr",
    original: { test: "Glucose", value: 95, unit: "mg/dL", refMin: 70, refMax: 100 },
    referenceRangeSource: "lab_provided",
    normalization: {
      version: "2026-10-15",
      aliasMatched: true,
      unitConverted: false,
      loincMapping: "curated_v1",
    },
    ...overrides,
  };
}

async function getLabs(query = "") {
  const { GET } = await import("../../src/app/api/labs/route.ts");
  return GET(new Request(`http://localhost/api/labs${query}`));
}

describe("labs pagination (T01)", () => {
  test("following nextCursor enumerates 1250 rows exactly once", async () => {
    const base = Date.UTC(2026, 0, 1);
    const docs = Array.from({ length: 1250 }, (_, i) =>
      rowDoc({ date: new Date(base + i * 60_000), value: 90 + (i % 10) }),
    );
    await LabResult.insertMany(docs);

    const seen = [];
    let cursor = null;
    let pages = 0;
    for (;;) {
      const res = await getLabs(cursor ? `?cursor=${encodeURIComponent(cursor)}` : "");
      assert.equal(res.status, 200);
      const data = await res.json();
      pages += 1;
      seen.push(...data.labs.map((l) => l.id));
      if (!data.hasMore) {
        assert.equal(data.nextCursor, null);
        break;
      }
      assert.ok(data.nextCursor, "hasMore without a cursor");
      cursor = data.nextCursor;
      assert.ok(pages < 10, "pagination must terminate");
    }
    assert.equal(pages, 3); // 500 + 500 + 250
    assert.equal(seen.length, 1250);
    assert.equal(new Set(seen).size, 1250, "no row duplicated or omitted across pages");
  });

  test("equal dates resolve by stable _id order across small pages", async () => {
    const sameDay = new Date("2026-06-15T00:00:00.000Z");
    const docs = Array.from({ length: 30 }, () =>
      rowDoc({ test: "BurstAnalyte", canonicalName: "BurstAnalyte", date: sameDay }),
    );
    await LabResult.insertMany(docs);

    const seen = [];
    let cursor = null;
    for (;;) {
      const q = cursor
        ? `?test=BurstAnalyte&limit=7&cursor=${encodeURIComponent(cursor)}`
        : "?test=BurstAnalyte&limit=7";
      const res = await getLabs(q);
      assert.equal(res.status, 200);
      const data = await res.json();
      seen.push(...data.labs.map((l) => l.id));
      if (!data.hasMore) break;
      cursor = data.nextCursor;
    }
    assert.equal(seen.length, 30);
    assert.equal(new Set(seen).size, 30);
    // Equal dates resolve by _id descending — the route's total order.
    const expected = await LabResult.find({ canonicalName: "BurstAnalyte" })
      .select("_id")
      .sort({ _id: -1 })
      .lean();
    assert.deepEqual(
      seen,
      expected.map((d) => String(d._id)),
    );
  });

  test("an invalid cursor is a 400 with a restartable code", async () => {
    await LabResult.create(rowDoc());
    const res = await getLabs("?cursor=not-a-real-cursor");
    assert.equal(res.status, 400);
    assert.equal((await res.json()).code, "INVALID_CURSOR");
  });
});
