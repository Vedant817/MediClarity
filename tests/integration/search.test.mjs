// F04 (reliability plan §6): universal record search — alias-aware
// analyte matching, laboratory/date/verification/sharing filters,
// stable cursor paging, and strict owner scoping. Document text is
// deliberately not searched (coverage says so).
import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { MongoMemoryServer } from "mongodb-memory-server";
import mongoose from "mongoose";
import { setSession } from "./stubs/clerk-auth.mjs";

const USER = "user_search";
const OTHER = "user_search_other";

let mongod;
let connectDB;
let Report;
let LabResult;
let VaultShare;

before(async () => {
  mongod = await MongoMemoryServer.create();
  process.env.MONGO_URI = mongod.getUri("mediclarity_search");
  ({ default: connectDB } = await import("../../src/lib/db.ts"));
  ({ default: Report } = await import("../../src/models/report.ts"));
  ({ default: LabResult } = await import("../../src/models/labResult.ts"));
  ({ default: VaultShare } = await import("../../src/models/vaultShare.ts"));
  await connectDB();
  setSession(USER);
});

after(async () => {
  await mongoose.connection.dropDatabase().catch(() => {});
  await mongoose.disconnect().catch(() => {});
  await mongod?.stop();
});

function lab(reportId, userId, name, value, date, extra = {}) {
  return {
    userId,
    reportId,
    test: name,
    canonicalName: name,
    value,
    unit: "u",
    ucumUnit: "u",
    refMin: 1,
    refMax: 10,
    flag: "normal",
    date: new Date(date),
    source: "ocr",
    original: { test: name, value, unit: "u" },
    referenceRangeSource: "lab_provided",
    normalization: {
      version: "v",
      aliasMatched: true,
      unitConverted: false,
      loincMapping: "curated_v1",
    },
    ...extra,
  };
}

let metroReportId;

beforeEach(async () => {
  await Promise.all([Report.deleteMany({}), LabResult.deleteMany({}), VaultShare.deleteMany({})]);
  const city = await Report.create({
    userId: USER,
    fileUrl: "https://example.invalid/city.pdf",
    summary: "thyroid panel from city",
    ocr: "x",
    sourceLab: "City Diagnostics",
    reportDate: new Date("2026-01-05T00:00:00.000Z"),
  });
  const metro = await Report.create({
    userId: USER,
    fileUrl: "https://example.invalid/metro.pdf",
    summary: "metro report",
    ocr: "x",
    sourceLab: "Metro Labs",
    reportDate: new Date("2026-04-05T00:00:00.000Z"),
  });
  metroReportId = metro._id;
  await LabResult.insertMany([
    lab(city._id, USER, "TSH", 4.2, "2026-01-05T00:00:00.000Z"),
    lab(city._id, USER, "HbA1c", 6.9, "2026-01-05T00:00:00.000Z", { valueGrounded: false }),
    lab(metro._id, USER, "TSH", 3.1, "2026-04-05T00:00:00.000Z"),
    lab(metro._id, USER, "Glucose", 95, "2026-04-05T00:00:00.000Z"),
    lab(metro._id, OTHER, "TSH", 99, "2026-04-05T00:00:00.000Z"),
  ]);
});

async function search(query = "") {
  const { GET } = await import("../../src/app/api/search/route.ts");
  const res = await GET(new Request(`http://localhost/api/search${query}`));
  return { status: res.status, body: await res.json() };
}

describe("universal search (F04)", () => {
  test("alias query finds the canonical analyte across reports, owner-scoped", async () => {
    const { status, body } = await search("?q=thyroid%20stimulating%20hormone");
    assert.equal(status, 200);
    assert.deepEqual(
      body.labs.map((l) => l.value).sort(),
      [3.1, 4.2],
      "both TSH rows, never the other user's 99",
    );
    assert.equal(body.coverage.totalMatches, 2);
    assert.match(body.coverage.searchedScope, /document text not searched/);
  });

  test("laboratory name finds that lab's rows via its reports", async () => {
    const { body } = await search("?q=City%20Diagnostics");
    assert.deepEqual(body.labs.map((l) => l.canonicalName).sort(), ["HbA1c", "TSH"]);
  });

  test("verifiedOnly excludes ungrounded rows; date range bounds results", async () => {
    const verified = await search("?verifiedOnly=1");
    assert.equal(
      verified.body.labs.some((l) => l.valueGrounded === false),
      false,
    );

    const ranged = await search("?from=2026-04-01&to=2026-04-30");
    assert.deepEqual(ranged.body.labs.map((l) => l.canonicalName).sort(), ["Glucose", "TSH"]);
    assert.equal((await search("?from=2026-02-30")).status, 400);
  });

  test("sharedOnly restricts to reports with a live share", async () => {
    await VaultShare.create({
      reportId: metroReportId,
      ownerId: USER,
      tokenHash: "x".repeat(64),
      expiresAt: new Date(Date.now() + 86_400_000),
    });
    const { body } = await search("?sharedOnly=1");
    assert.ok(body.labs.length > 0);
    assert.ok(body.labs.every((l) => l.reportId === String(metroReportId)));
  });

  test("cursor paging enumerates without duplicates; bad cursor is 400", async () => {
    const seen = [];
    let cursor = null;
    for (;;) {
      const { status, body } = await search(
        cursor ? `?limit=2&cursor=${encodeURIComponent(cursor)}` : "?limit=2",
      );
      assert.equal(status, 200);
      seen.push(...body.labs.map((l) => l.id));
      if (!body.hasMore) break;
      cursor = body.nextCursor;
      assert.ok(cursor);
    }
    assert.equal(seen.length, 4);
    assert.equal(new Set(seen).size, 4);
    assert.equal((await search("?cursor=garbage")).status, 400);
  });
});
