// T04 (reliability plan §5.2): point-to-source resolution — a chart
// point resolves to its exact report/page/measurement, unlocated
// values say so plainly, and deleted or foreign rows are opaque 404s.
import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { MongoMemoryServer } from "mongodb-memory-server";
import mongoose from "mongoose";
import { setSession } from "./stubs/clerk-auth.mjs";

const USER = "user_source";
const OTHER = "user_source_other";

let mongod;
let connectDB;
let Report;
let LabResult;
let LabCorrection;
let Subscription;
let reportId;

before(async () => {
  mongod = await MongoMemoryServer.create();
  process.env.MONGO_URI = mongod.getUri("mediclarity_source");
  ({ default: connectDB } = await import("../../src/lib/db.ts"));
  ({ default: Report } = await import("../../src/models/report.ts"));
  ({ default: LabResult } = await import("../../src/models/labResult.ts"));
  ({ default: LabCorrection } = await import("../../src/models/labCorrection.ts"));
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
  await LabCorrection.deleteMany({});
  const report = await Report.create({
    userId: USER,
    fileUrl: "https://example.invalid/source.pdf",
    summary: "source report",
    ocr: "x",
    reportDate: new Date("2026-12-01T00:00:00.000Z"),
  });
  reportId = report._id;
});

function labDoc(overrides = {}) {
  return {
    userId: USER,
    reportId,
    test: "Hemoglobin",
    canonicalName: "Hemoglobin",
    value: 13.2,
    unit: "g/dL",
    ucumUnit: "g/dL",
    refMin: 12,
    refMax: 15,
    flag: "normal",
    date: new Date("2026-12-01T00:00:00.000Z"),
    source: "pdf-text",
    original: { test: "Hemoglobin", value: 13.2, unit: "g/dL", refMin: 12, refMax: 15 },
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

async function getSource(id) {
  const { GET } = await import("../../src/app/api/labs/[id]/source/route.ts");
  return GET(new Request("http://localhost/api/labs/x/source"), {
    params: Promise.resolve({ id }),
  });
}

describe("lab source resolution (T04)", () => {
  test("located: born-digital span resolves to page and quote", async () => {
    const lab = await LabResult.create(
      labDoc({
        sourceSpan: { page: 2, x: 40, y: 120, w: 200, h: 12, quote: "Hemoglobin 13.2 g/dL" },
      }),
    );
    const res = await getSource(String(lab._id));
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.located, true);
    assert.equal(body.page, 2);
    assert.equal(body.quote, "Hemoglobin 13.2 g/dL");
    assert.equal(body.reportId, String(reportId));
    assert.equal(body.corrected, false);
  });

  test("unlocated: OCR-path rows say so plainly instead of guessing", async () => {
    const lab = await LabResult.create(labDoc());
    const res = await getSource(String(lab._id));
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.located, false);
    assert.equal(body.page, null);
    assert.equal(body.quote, null);
  });

  test("corrected rows are marked as corrected-by-user", async () => {
    const lab = await LabResult.create(labDoc({ confidence: "corrected" }));
    await LabCorrection.create({
      userId: USER,
      reportId,
      labResultId: lab._id,
      state: "committed",
      before: { value: 12.0, unit: "g/dL" },
      after: { value: 13.2, unit: "g/dL" },
    });
    const res = await getSource(String(lab._id));
    assert.equal((await res.json()).corrected, true);
  });

  test("deleted, foreign and malformed ids are opaque 404s", async () => {
    const lab = await LabResult.create(labDoc());
    await LabResult.deleteOne({ _id: lab._id });
    assert.equal((await getSource(String(lab._id))).status, 404);

    const foreign = await LabResult.create(labDoc({ userId: OTHER }));
    assert.equal((await getSource(String(foreign._id))).status, 404);
    assert.equal((await getSource("not-an-id")).status, 404);
    const body = await (await getSource(String(foreign._id))).json();
    assert.equal(body.code, "SOURCE_NOT_FOUND");
  });
});
