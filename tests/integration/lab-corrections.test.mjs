// Goal 5/7 extraction trust: lab-value corrections.
// Owner can correct value/unit (re-normalized server-side from PRINTED
// fields; ranges never client-settable), history is append-only,
// cross-user and unauthenticated writes are refused.
import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { MongoMemoryServer } from "mongodb-memory-server";
import mongoose from "mongoose";
import { setSession } from "./stubs/clerk-auth.mjs";

const ALICE = "user_correct_alice";
const BOB = "user_correct_bob";

let mongod;
let connectDB;
let Report, LabResult, LabCorrection;

before(async () => {
  mongod = await MongoMemoryServer.create();
  process.env.MONGO_URI = mongod.getUri("mediclarity_corrections");
  ({ default: connectDB } = await import("../../src/lib/db.ts"));
  ({ default: Report } = await import("../../src/models/report.ts"));
  ({ default: LabResult } = await import("../../src/models/labResult.ts"));
  ({ default: LabCorrection } = await import("../../src/models/labCorrection.ts"));
  await connectDB();
});

after(async () => {
  await mongoose.connection.dropDatabase().catch(() => {});
  await mongoose.disconnect().catch(() => {});
  await mongod?.stop();
});

beforeEach(async () => {
  await Promise.all([
    Report.deleteMany({}),
    LabResult.deleteMany({}),
    LabCorrection.deleteMany({}),
  ]);
});

async function seed() {
  const report = await Report.create({
    userId: ALICE,
    fileUrl: "https://example.invalid/report.pdf",
    summary: "s",
    ocr: "Hemoglobin 12.3 g/dL (13.0 - 17.0)",
  });
  const lab = await LabResult.create({
    userId: ALICE,
    reportId: report._id,
    test: "Hemoglobin (Hb)",
    canonicalName: "Hemoglobin",
    value: 12.3,
    unit: "g/dL",
    refMin: 13.0,
    refMax: 17.0,
    flag: "low",
    original: { test: "Hemoglobin (Hb)", value: 12.3, unit: "g/dL", refMin: 13.0, refMax: 17.0 },
    referenceRangeSource: "lab_provided",
    normalization: {
      version: "v1",
      aliasMatched: true,
      unitConverted: false,
      loincMapping: "none",
    },
  });
  return { report, lab };
}

function invoke(handler, { method, reportId, labId, body } = {}) {
  return handler(
    new Request(`http://localhost/api/reports/${reportId}/labs/${labId}`, {
      method,
      headers: body ? { "content-type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    }),
    { params: Promise.resolve({ id: reportId, labId }) },
  );
}

describe("lab corrections", () => {
  test("owner correction updates value, keeps printed range, records history", async () => {
    const { report, lab } = await seed();
    setSession(ALICE);
    const { PATCH, GET } = await import("../../src/app/api/reports/[id]/labs/[labId]/route.ts");
    const res = await invoke(PATCH, {
      method: "PATCH",
      reportId: String(report._id),
      labId: String(lab._id),
      body: { value: 13.1 },
    });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.lab.value, 13.1);

    const stored = await LabResult.findById(lab._id).lean();
    assert.equal(stored.value, 13.1);
    assert.equal(stored.confidence, "corrected");
    assert.equal(stored.refMin, 13.0);
    assert.equal(stored.refMax, 17.0);
    assert.equal(stored.flag, "normal");

    const histRes = await invoke(GET, {
      method: "GET",
      reportId: String(report._id),
      labId: String(lab._id),
    });
    assert.equal(histRes.status, 200);
    const hist = await histRes.json();
    assert.equal(hist.corrections.length, 1);
    assert.equal(hist.corrections[0].before.value, 12.3);
    assert.equal(hist.corrections[0].after.value, 13.1);
  });

  test("range injection is rejected (strict schema), range unchanged", async () => {
    const { report, lab } = await seed();
    setSession(ALICE);
    const { PATCH } = await import("../../src/app/api/reports/[id]/labs/[labId]/route.ts");
    const res = await invoke(PATCH, {
      method: "PATCH",
      reportId: String(report._id),
      labId: String(lab._id),
      body: { value: 5, refMin: 0, refMax: 999 },
    });
    assert.equal(res.status, 400);
    const stored = await LabResult.findById(lab._id).lean();
    assert.equal(stored.refMin, 13.0);
    assert.equal(stored.value, 12.3);
  });

  test("cross-user correction is 404 and does not mutate", async () => {
    const { report, lab } = await seed();
    setSession(BOB);
    const { PATCH } = await import("../../src/app/api/reports/[id]/labs/[labId]/route.ts");
    const res = await invoke(PATCH, {
      method: "PATCH",
      reportId: String(report._id),
      labId: String(lab._id),
      body: { value: 99 },
    });
    assert.equal(res.status, 404);
    const stored = await LabResult.findById(lab._id).lean();
    assert.equal(stored.value, 12.3);
    assert.equal(await LabCorrection.countDocuments({ labResultId: lab._id }), 0);
  });

  test("malformed ids are 404, not 500 (Tech recheck2)", async () => {
    setSession(ALICE);
    const { PATCH, GET } = await import("../../src/app/api/reports/[id]/labs/[labId]/route.ts");
    const patched = await invoke(PATCH, {
      method: "PATCH",
      reportId: "not-an-objectid",
      labId: "also-not-valid",
      body: { value: 1 },
    });
    assert.equal(patched.status, 404);
    const got = await invoke(GET, {
      method: "GET",
      reportId: "not-an-objectid",
      labId: "also-not-valid",
    });
    assert.equal(got.status, 404);
  });

  test("multi-band correction preserves printed band, flag provenance and original (Clinical N8)", async () => {
    const report = await Report.create({
      userId: ALICE,
      fileUrl: "https://example.invalid/banded.pdf",
      summary: "s",
      ocr: "Hemoglobin 14 g/dL",
    });
    const lab = await LabResult.create({
      userId: ALICE,
      reportId: report._id,
      test: "Hemoglobin (Hb)",
      canonicalName: "Hemoglobin",
      value: 14,
      unit: "g/dL",
      refMin: 11.0,
      refMax: 15.5,
      refText: "Child: 11.0 - 15.5; Adult: 13.0 - 17.0",
      refBands: [
        { label: "Child", text: "11.0 - 15.5", min: 11.0, max: 15.5 },
        { label: "Adult", text: "13.0 - 17.0", min: 13.0, max: 17.0 },
      ],
      bandLabel: "Child",
      flag: "normal",
      flagAsPrinted: "normal",
      original: { test: "Hemoglobin (Hb)", value: 14, unit: "g/dL", refMin: 11.0, refMax: 15.5 },
      referenceRangeSource: "lab_provided",
      normalization: {
        version: "v1",
        aliasMatched: true,
        unitConverted: false,
        loincMapping: "none",
      },
    });
    setSession(ALICE);
    const { PATCH } = await import("../../src/app/api/reports/[id]/labs/[labId]/route.ts");
    const res = await invoke(PATCH, {
      method: "PATCH",
      reportId: String(report._id),
      labId: String(lab._id),
      body: { value: 16 },
    });
    assert.equal(res.status, 200);
    const stored = await LabResult.findById(lab._id).lean();
    assert.equal(stored.value, 16);
    assert.equal(stored.bandLabel, "Child");
    assert.equal(stored.flag, "high"); // 16 > printed Child max 15.5
    assert.equal(stored.flagAsPrinted, "normal");
    assert.equal(stored.original.value, 14); // printed snapshot untouched
  });

  test("unauthenticated correction is 401", async () => {
    const { report, lab } = await seed();
    setSession(null);
    const { PATCH } = await import("../../src/app/api/reports/[id]/labs/[labId]/route.ts");
    const res = await invoke(PATCH, {
      method: "PATCH",
      reportId: String(report._id),
      labId: String(lab._id),
      body: { value: 1 },
    });
    assert.equal(res.status, 401);
  });
});
