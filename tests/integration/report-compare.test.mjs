// T02/F02 (reliability plan §5.2/§6): two-report comparison against
// the real route — compatible pairs compare numerically, unit/code
// changes partition as incompatible, unverified values go to needs
// review, and cross-user ids never resolve.
import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { MongoMemoryServer } from "mongodb-memory-server";
import mongoose from "mongoose";
import { setSession } from "./stubs/clerk-auth.mjs";

const USER = "user_compare";
const OTHER = "user_compare_other";

let mongod;
let connectDB;
let Report;
let LabResult;
let Subscription;
let olderId;
let newerId;

function row(reportId, userId, overrides) {
  return {
    userId,
    reportId,
    test: "Hemoglobin",
    canonicalName: "Hemoglobin",
    value: 13,
    unit: "g/dL",
    ucumUnit: "g/dL",
    refMin: 12,
    refMax: 15,
    flag: "normal",
    date: new Date("2026-11-01T00:00:00.000Z"),
    source: "ocr",
    original: { test: "Hemoglobin", value: 13, unit: "g/dL", refMin: 12, refMax: 15 },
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

before(async () => {
  mongod = await MongoMemoryServer.create();
  process.env.MONGO_URI = mongod.getUri("mediclarity_compare");
  ({ default: connectDB } = await import("../../src/lib/db.ts"));
  ({ default: Report } = await import("../../src/models/report.ts"));
  ({ default: LabResult } = await import("../../src/models/labResult.ts"));
  ({ default: Subscription } = await import("../../src/models/subscription.ts"));
  await connectDB();
  for (const userId of [USER, OTHER]) {
    await Subscription.create({
      userId,
      plan: "pro",
      status: "active",
      currentPeriodEnd: new Date(Date.now() + 86_400_000),
    });
  }
});

after(async () => {
  await mongoose.connection.dropDatabase().catch(() => {});
  await mongoose.disconnect().catch(() => {});
  await mongod?.stop();
});

beforeEach(async () => {
  await LabResult.deleteMany({});
  await Report.deleteMany({});
  const older = await Report.create({
    userId: USER,
    fileUrl: "https://example.invalid/older.pdf",
    summary: "older",
    ocr: "x",
    reportDate: new Date("2026-11-01T00:00:00.000Z"),
  });
  const newer = await Report.create({
    userId: USER,
    fileUrl: "https://example.invalid/newer.pdf",
    summary: "newer",
    ocr: "x",
    reportDate: new Date("2026-12-01T00:00:00.000Z"),
  });
  olderId = String(older._id);
  newerId = String(newer._id);
  const day = (d) => new Date(`${d}T00:00:00.000Z`);
  await LabResult.insertMany([
    // Repeated, comparable: Hemoglobin rises 12.0 → 13.0.
    row(older._id, USER, { value: 12, date: day("2026-11-01") }),
    row(newer._id, USER, { value: 13, date: day("2026-12-01") }),
    // Incompatible: glucose unit changes mg/dL → mmol/L between reports.
    row(older._id, USER, {
      test: "Glucose, Fasting",
      canonicalName: "Glucose",
      value: 95,
      unit: "mg/dL",
      ucumUnit: "mg/dL",
      date: day("2026-11-01"),
    }),
    row(newer._id, USER, {
      test: "Glucose, Fasting",
      canonicalName: "Glucose",
      value: 5.3,
      unit: "mmol/L",
      ucumUnit: "mmol/L",
      date: day("2026-12-01"),
    }),
    // Only in the older report.
    row(older._id, USER, {
      test: "Urea",
      canonicalName: "Urea",
      value: 28,
      date: day("2026-11-01"),
    }),
    // Only in the newer report.
    row(newer._id, USER, {
      test: "Ferritin",
      canonicalName: "Ferritin",
      value: 84,
      unit: "ng/mL",
      ucumUnit: "ng/mL",
      date: day("2026-12-01"),
    }),
    // Needs review: paired series, newer value ungrounded.
    row(older._id, USER, {
      test: "Vitamin D",
      canonicalName: "Vitamin D",
      value: 22,
      unit: "ng/mL",
      ucumUnit: "ng/mL",
      date: day("2026-11-01"),
    }),
    row(newer._id, USER, {
      test: "Vitamin D",
      canonicalName: "Vitamin D",
      value: 31,
      unit: "ng/mL",
      ucumUnit: "ng/mL",
      valueGrounded: false,
      date: day("2026-12-01"),
    }),
  ]);
});

async function compare(from, to) {
  const { GET } = await import("../../src/app/api/reports/compare/route.ts");
  return GET(new Request(`http://localhost/api/reports/compare?from=${from}&to=${to}`));
}

describe("two-report comparison (T02)", () => {
  test("partitions repeated / new / absent / incompatible / needs-review", async () => {
    setSession(USER);
    const res = await compare(olderId, newerId);
    assert.equal(
      res.status,
      200,
      await res
        .clone()
        .text()
        .catch(() => ""),
    );
    const body = await res.json();

    assert.equal(body.olderId, olderId);
    assert.equal(body.newerId, newerId);
    assert.equal(body.swapped, false);

    assert.equal(body.repeated.length, 1);
    assert.equal(body.repeated[0].name, "Hemoglobin");
    assert.equal(body.repeated[0].change, 1);
    assert.equal(body.repeated[0].direction, "higher");
    assert.equal(body.repeated[0].before.reportId, olderId);
    assert.equal(body.repeated[0].after.reportId, newerId);

    assert.deepEqual(
      body.newlyPresent.map((r) => r.canonicalName),
      ["Ferritin"],
    );
    assert.deepEqual(
      body.absentFromLatest.map((r) => r.canonicalName),
      ["Urea"],
    );

    assert.equal(body.incompatible.length, 1);
    assert.equal(body.incompatible[0].name, "Glucose");
    assert.equal(body.incompatible[0].before.unit, "mg/dL");
    assert.equal(body.incompatible[0].after.unit, "mmol/L");

    assert.equal(body.needsReview.length, 1);
    assert.equal(body.needsReview[0].row.canonicalName, "Vitamin D");
    assert.equal(body.needsReview[0].row.reportId, newerId);
    assert.equal(body.needsReview[0].counterpart.reportId, olderId);
  });

  test("swapped arguments resolve to chronological order and say so", async () => {
    setSession(USER);
    const res = await compare(newerId, olderId);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.swapped, true);
    assert.equal(body.olderId, olderId);
    assert.equal(body.repeated[0].direction, "higher");
  });

  test("same report twice is a 400; another user's reports are 404", async () => {
    setSession(USER);
    const same = await compare(olderId, olderId);
    assert.equal(same.status, 400);
    assert.equal((await same.json()).code, "SAME_REPORT");

    setSession(OTHER);
    const foreign = await compare(olderId, newerId);
    assert.equal(foreign.status, 404);
  });
});
