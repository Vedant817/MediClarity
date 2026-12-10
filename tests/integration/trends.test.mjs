// P6 T6.3 -- the trends API against a real database and the real route
// handler, then the series/delta layer on exactly what the API returned.
// Identity is mocked at the Clerk boundary only.
import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { MongoMemoryServer } from "mongodb-memory-server";
import mongoose from "mongoose";
import { setSession } from "./stubs/clerk-auth.mjs";

const USER = "user_trends";

let mongod;
let connectDB;
let Report;
let LabResult;
let Subscription;

before(async () => {
  mongod = await MongoMemoryServer.create();
  process.env.MONGO_URI = mongod.getUri("mediclarity_trends");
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

let reportId;

beforeEach(async () => {
  await LabResult.deleteMany({});
  await Report.deleteMany({});
  const report = await Report.create({
    userId: USER,
    fileUrl: "https://example.invalid/trends.pdf",
    summary: "trend report",
    ocr: "x",
  });
  reportId = report._id;
});

function row(overrides) {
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

function request(path) {
  return new Request(`http://localhost${path}`);
}

describe("the trends API payload", () => {
  test("keeps glucose variants apart and exposes the upload date", async () => {
    await LabResult.create([
      row({
        test: "Fasting Blood Sugar",
        localCode: "MC-GLU-F",
        date: new Date("2026-01-05T00:00:00.000Z"),
      }),
      row({
        test: "Fasting Blood Sugar",
        localCode: "MC-GLU-F",
        value: 102,
        date: new Date("2026-04-05T00:00:00.000Z"),
      }),
      row({
        test: "Postprandial Blood Sugar",
        localCode: "MC-GLU-PP",
        value: 140,
        date: new Date("2026-01-05T00:00:00.000Z"),
      }),
    ]);

    const { GET } = await import("../../src/app/api/labs/route.ts");
    const response = await GET(request("/api/labs?groupBy=test"));
    assert.equal(response.status, 200);
    const { labs } = await response.json();
    assert.equal(labs.length, 3);

    const fasting = labs.filter((lab) => lab.localCode === "MC-GLU-F");
    const postMeal = labs.find((lab) => lab.localCode === "MC-GLU-PP");
    assert.equal(new Set(fasting.map((lab) => lab.seriesKey)).size, 1);
    assert.notEqual(fasting[0].seriesKey, postMeal.seriesKey);

    for (const lab of labs) {
      assert.match(lab.uploadedAt, /^\d{4}-\d{2}-\d{2}T/);
    }
    assert.deepEqual(labs.map((lab) => lab.date).sort(), [
      "2026-01-05T00:00:00.000Z",
      "2026-01-05T00:00:00.000Z",
      "2026-04-05T00:00:00.000Z",
    ]);
  });

  test("the returned rows build a series with a directional delta", async () => {
    await LabResult.create([
      row({
        canonicalName: "HbA1c",
        test: "HbA1c",
        value: 7.9,
        unit: "%",
        ucumUnit: "%",
        refMin: 4,
        refMax: 5.6,
        original: { test: "HbA1c", value: 7.9, unit: "%", refMin: 4, refMax: 5.6 },
        date: new Date("2026-01-05T00:00:00.000Z"),
      }),
      row({
        canonicalName: "HbA1c",
        test: "HbA1c",
        value: 7.1,
        unit: "%",
        ucumUnit: "%",
        refMin: 4,
        refMax: 5.6,
        original: { test: "HbA1c", value: 7.1, unit: "%", refMin: 4, refMax: 5.6 },
        date: new Date("2026-04-05T00:00:00.000Z"),
      }),
    ]);

    const { GET } = await import("../../src/app/api/labs/route.ts");
    const { labs } = await (await GET(request("/api/labs"))).json();
    const { buildSeries, deltaFor, bundleRows } = await import("../../src/lib/trend-series.ts");
    const series = buildSeries(labs);
    assert.equal(series.length, 1);
    assert.deepEqual(
      series[0].points.map((point) => point.value),
      [7.9, 7.1],
    );
    const delta = deltaFor(series[0]);
    assert.equal(delta.direction, "lower");
    assert.equal(delta.range, "outside");
    assert.doesNotMatch(delta.headline, /diagnos|normal|concern|improv|worse/i);
    const diabetes = bundleRows("diabetes", labs);
    assert.equal(Boolean(diabetes[0].series), true);
  });
});
