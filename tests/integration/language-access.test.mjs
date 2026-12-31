// F11 search synonyms (flag-gated): common phrasing widens search
// to curated canonical analytes only when FEATURE_LANGUAGE_ACCESS
// is on; with the flag off the legacy behaviour is unchanged. The
// translate route's LLM path is not exercised here (no provider in
// tests) — marker verification is unit-tested in
// tests/language-access.test.mjs.
import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { MongoMemoryServer } from "mongodb-memory-server";
import mongoose from "mongoose";
import { setSession } from "./stubs/clerk-auth.mjs";

const USER = "user_language_access";

let mongod;
let connectDB;
let Report;
let LabResult;

before(async () => {
  mongod = await MongoMemoryServer.create();
  process.env.MONGO_URI = mongod.getUri("mediclarity_language_access");
  ({ default: connectDB } = await import("../../src/lib/db.ts"));
  ({ default: Report } = await import("../../src/models/report.ts"));
  ({ default: LabResult } = await import("../../src/models/labResult.ts"));
  await connectDB();
  setSession(USER);
});

after(async () => {
  await mongoose.connection.dropDatabase().catch(() => {});
  await mongoose.disconnect().catch(() => {});
  await mongod?.stop();
});

beforeEach(async () => {
  await Promise.all([Report.deleteMany({}), LabResult.deleteMany({})]);
  const report = await Report.create({
    userId: USER,
    fileUrl: "https://example.invalid/r.pdf",
    summary: "s",
    ocr: "x",
    reportDate: new Date("2026-03-01T00:00:00.000Z"),
  });
  await LabResult.insertMany([
    {
      userId: USER,
      reportId: report._id,
      test: "Glucose, Fasting",
      canonicalName: "Glucose",
      value: 98,
      unit: "mg/dL",
      ucumUnit: "mg/dL",
      refMin: 70,
      refMax: 99,
      flag: "normal",
      date: new Date("2026-03-01T00:00:00.000Z"),
      source: "ocr",
      original: { test: "Glucose, Fasting", value: 98, unit: "mg/dL" },
      referenceRangeSource: "lab_provided",
      normalization: {
        version: "v",
        aliasMatched: true,
        unitConverted: false,
        loincMapping: "curated_v1",
      },
    },
  ]);
});

async function search(query) {
  const { GET } = await import("../../src/app/api/search/route.ts");
  const res = await GET(new Request(`http://localhost/api/search?${query}`));
  return { status: res.status, body: await res.json() };
}

describe("language-access search synonyms (F11)", () => {
  test("flag off: 'sugar' does not widen to Glucose", async () => {
    delete process.env.FEATURE_LANGUAGE_ACCESS;
    const { status, body } = await search("q=sugar");
    assert.equal(status, 200);
    assert.equal(body.coverage.totalMatches, 0);
    process.env.FEATURE_LANGUAGE_ACCESS = "true";
  });

  test("flag on: 'sugar' and 'blood sugar' find the Glucose result", async () => {
    process.env.FEATURE_LANGUAGE_ACCESS = "true";
    const sugar = await search("q=sugar");
    assert.equal(sugar.body.coverage.totalMatches, 1);
    assert.equal(sugar.body.labs[0].canonicalName, "Glucose");

    const bloodSugar = await search("q=blood%20sugar");
    assert.equal(bloodSugar.body.coverage.totalMatches, 1);

    // Direct canonical search still works exactly as before.
    const direct = await search("q=Glucose");
    assert.equal(direct.body.coverage.totalMatches, 1);
  });
});
