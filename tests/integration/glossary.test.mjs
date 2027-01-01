// F07 (reliability plan §6): glossary API — reviewed education kept
// separate from the caller's own latest result (with printed range
// or not-provided copy), owner-scoped personal context, level and
// language handling, browse list.
import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { MongoMemoryServer } from "mongodb-memory-server";
import mongoose from "mongoose";
import { setSession } from "./stubs/clerk-auth.mjs";

const USER = "user_glossary";
const OTHER = "user_glossary_other";

let mongod;
let connectDB;
let Report;
let LabResult;

before(async () => {
  mongod = await MongoMemoryServer.create();
  process.env.MONGO_URI = mongod.getUri("mediclarity_glossary");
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

function lab(reportId, userId, canonicalName, value, date, refMin, refMax) {
  return {
    userId,
    reportId,
    test: canonicalName,
    canonicalName,
    value,
    unit: "u",
    ucumUnit: "u",
    refMin,
    refMax,
    flag: "normal",
    date: new Date(date),
    source: "ocr",
    original: { test: canonicalName, value, unit: "u" },
    referenceRangeSource: refMin === null && refMax === null ? "not_provided" : "lab_provided",
    normalization: {
      version: "v",
      aliasMatched: true,
      unitConverted: false,
      loincMapping: "curated_v1",
    },
  };
}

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
    lab(report._id, USER, "TSH", 3.0, "2026-01-01T00:00:00.000Z", 0.4, 4.5),
    lab(report._id, USER, "TSH", 4.2, "2026-03-01T00:00:00.000Z", 0.4, 4.5),
    lab(report._id, USER, "Vitamin D", 18, "2026-03-01T00:00:00.000Z", null, null),
    lab(report._id, USER, "Creatinine", 0.9, "2026-03-01T00:00:00.000Z", 0.5, 1.2),
  ]);
});

async function glossary(query = "") {
  const { GET } = await import("../../src/app/api/glossary/route.ts");
  const res = await GET(new Request(`http://localhost/api/glossary${query}`));
  return { status: res.status, body: await res.json() };
}

describe("personal glossary (F07)", () => {
  test("flag off returns feature_disabled 404", async () => {
    delete process.env.FEATURE_GLOSSARY;
    const { status, body } = await glossary("?term=TSH");
    assert.equal(status, 404);
    assert.equal(body.feature, "glossary");
    process.env.FEATURE_GLOSSARY = "true";
  });

  test("alias resolves reviewed education plus the latest personal result with printed range", async () => {
    process.env.FEATURE_GLOSSARY = "true";
    const { status, body } = await glossary("?term=thyroid%20stimulating%20hormone");
    assert.equal(status, 200);
    assert.equal(body.candidates.length, 1);
    const candidate = body.candidates[0];
    assert.equal(candidate.kind, "term");
    assert.equal(candidate.explanation.levelUsed, "standard");
    assert.match(candidate.explanation.text, /pituitary signal/);
    assert.match(candidate.educationNote, /not your result/);
    assert.equal(candidate.personal.value, 4.2, "latest TSH, not the older 3.0");
    assert.equal(candidate.personal.rangeState, "printed");
    assert.equal(candidate.personal.rangeLabel, "0.4-4.5");
    assert.ok(candidate.suggestedQuestions.length > 0);
  });

  test("levels: simple is shorter, detailed includes the why-repeated text", async () => {
    process.env.FEATURE_GLOSSARY = "true";
    const simple = await glossary("?term=TSH&level=simple");
    assert.equal(simple.body.candidates[0].explanation.levelUsed, "simple");
    const standard = await glossary("?term=TSH&level=standard");
    assert.ok(
      simple.body.candidates[0].explanation.text.length <
        standard.body.candidates[0].explanation.text.length,
    );
    const detailed = await glossary("?term=TSH&level=detailed");
    assert.equal(detailed.body.candidates[0].explanation.levelUsed, "detailed");
    assert.match(detailed.body.candidates[0].explanation.text, /dose changes/);

    assert.equal((await glossary("?term=TSH&level=expert")).status, 400);
    assert.equal((await glossary("?term=TSH&lang=x1!")).status, 400);
  });

  test("missing printed range uses the not-provided copy, never an invented range", async () => {
    process.env.FEATURE_GLOSSARY = "true";
    const { body } = await glossary("?term=Vitamin%20D");
    const candidate = body.candidates[0];
    assert.equal(candidate.personal.rangeState, "not-provided");
    assert.equal(candidate.personal.rangeLabel, "Not provided by the lab");
  });

  test("analyte-only terms expose identity + personal result without invented education", async () => {
    process.env.FEATURE_GLOSSARY = "true";
    const { body } = await glossary("?term=Creatinine");
    assert.equal(body.candidates.length, 1);
    assert.equal(body.candidates[0].kind, "analyte");
    assert.equal(body.candidates[0].explanation, null);
    assert.match(body.candidates[0].educationNote, /not published yet/);
    assert.equal(body.candidates[0].personal.value, 0.9);
  });

  test("personal context is owner-scoped; education is not", async () => {
    process.env.FEATURE_GLOSSARY = "true";
    setSession(OTHER);
    const { body } = await glossary("?term=TSH");
    assert.equal(body.candidates[0].personal, null);
    assert.match(body.candidates[0].explanation.text, /pituitary/);
    setSession(USER);
  });

  test("unsupported language falls back to English with a note; browse lists reviewed terms", async () => {
    process.env.FEATURE_GLOSSARY = "true";
    const hindi = await glossary("?term=TSH&lang=hi");
    assert.match(hindi.body.candidates[0].explanation.languageNote, /Not yet available in hi/);
    assert.equal(hindi.body.candidates[0].explanation.language, "en");

    const browse = await glossary();
    assert.equal(browse.body.entries.length, 7);
    assert.deepEqual(browse.body.entries.map((e) => e.slug).sort(), [
      "cbc",
      "hba1c",
      "lft-kft",
      "lipid-profile",
      "tsh",
      "vitamin-b12",
      "vitamin-d",
    ]);

    const unknown = await glossary("?term=definitely-not-a-test");
    assert.deepEqual(unknown.body.candidates, []);
    assert.equal(unknown.body.coverage.matched, 0);
  });
});
