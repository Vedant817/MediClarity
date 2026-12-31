// C02 (reliability plan §4.4): summaries are tagged with the lab-set
// revision they were generated from; a committed correction makes the
// stored summary stale (labelled, never silently current), and a
// replayed correction does not advance the revision twice.
import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { MongoMemoryServer } from "mongodb-memory-server";
import mongoose from "mongoose";
import { setSession } from "./stubs/clerk-auth.mjs";

const ALICE = "user_stale_alice";

let mongod;
let connectDB;
let Report, LabResult, LabCorrection;

before(async () => {
  mongod = await MongoMemoryServer.create();
  process.env.MONGO_URI = mongod.getUri("mediclarity_staleness");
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
    summary: "Hemoglobin was 12.3 g/dL in this report.",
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

describe("artifact staleness (C02)", () => {
  test("fresh summary is current; a correction makes it stale exactly once", async () => {
    const { report, lab } = await seed();
    const { GET } = await import("../../src/app/api/reports/[id]/route.ts");
    const { PATCH } = await import("../../src/app/api/reports/[id]/labs/[labId]/route.ts");
    setSession(ALICE);
    const params = { params: Promise.resolve({ id: String(report._id) }) };
    const labParams = {
      params: Promise.resolve({ id: String(report._id), labId: String(lab._id) }),
    };
    const patch = (body) =>
      PATCH(
        new Request("http://localhost/api", {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
        labParams,
      );

    const before1 = await (await GET(new Request("http://localhost/api"), params)).json();
    assert.equal(before1.report.summaryStale, false);
    assert.equal(before1.report.labsVersion, 0);

    const saved = await patch({ value: 14, operationKey: "op-stale-0001" });
    assert.equal(saved.status, 200);

    const after1 = await (await GET(new Request("http://localhost/api"), params)).json();
    assert.equal(after1.report.summaryStale, true);
    assert.equal(after1.report.labsVersion, 1);

    // Replay of the same operation must not advance the revision again.
    const replay = await patch({ value: 14, operationKey: "op-stale-0001" });
    assert.equal(replay.status, 200);
    assert.equal((await replay.json()).replayed, true);
    const after2 = await (await GET(new Request("http://localhost/api"), params)).json();
    assert.equal(after2.report.labsVersion, 1);
    assert.equal(after2.report.summaryStale, true);
  });

  test("C05: detail projection carries the grounding verdict for review grouping", async () => {
    const { report, lab } = await seed();
    await LabResult.updateOne({ _id: lab._id }, { $set: { valueGrounded: false } });
    const { GET } = await import("../../src/app/api/reports/[id]/route.ts");
    setSession(ALICE);
    const res = await GET(new Request("http://localhost/api"), {
      params: Promise.resolve({ id: String(report._id) }),
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.report.labs.length, 1);
    assert.equal(body.report.labs[0].valueGrounded, false);
  });
});
