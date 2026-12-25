// T0.9 — integration tests: real MongoDB (in-memory), real route handlers,
// mocked identity. No HTTP server and no browser.
//
// These exist because the unit suite cannot catch a wrong query, a missing
// tenant filter, or a handler that crashes on a real document.
//
// Run: npm run test:integration
import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { MongoMemoryServer } from "mongodb-memory-server";
import mongoose from "mongoose";
import { setSession } from "./stubs/clerk-auth.mjs";

const ALICE = "user_integration_alice";
const BOB = "user_integration_bob";

let mongod;
let connectDB;
let Report;

before(async () => {
  mongod = await MongoMemoryServer.create();
  process.env.MONGO_URI = mongod.getUri("mediclarity_integration");
  ({ default: connectDB } = await import("../../src/lib/db.ts"));
  ({ default: Report } = await import("../../src/models/report.ts"));
  await connectDB();
});

after(async () => {
  await mongoose.connection.dropDatabase().catch(() => {});
  await mongoose.disconnect().catch(() => {});
  await mongod?.stop();
});

beforeEach(async () => {
  await Report.deleteMany({});
});

function report(userId, overrides = {}) {
  return {
    userId,
    fileUrl: "https://example.invalid/report.pdf",
    summary: "Haemoglobin 13.2 g/dL (reference range printed on the report).",
    ocr: "Haemoglobin 13.2 g/dL",
    ...overrides,
  };
}

/** Call a route handler the way Next.js does: Request in, Response out. */
function invoke(handler, { method = "POST", url = "/api/reports/getReports", body } = {}) {
  return handler(
    new Request(`http://localhost${url}`, {
      method,
      headers: body ? { "content-type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    }),
    { params: Promise.resolve({}) },
  );
}

describe("GET reports route handler", () => {
  test("returns only the signed-in user's reports", async () => {
    await Report.create([
      report(ALICE, { createdAt: new Date("2026-01-02") }),
      report(ALICE, { createdAt: new Date("2026-01-01"), summary: "second" }),
      report(BOB, { summary: "another patient's report" }),
    ]);
    setSession(ALICE);

    const { POST } = await import("../../src/app/api/reports/getReports/route.ts");
    const response = await invoke(POST);
    const body = await response.json();

    assert.equal(response.status, 200);
    assert.equal(body.reports.length, 2, "another user's report must not be returned");
    for (const entry of body.reports) {
      // List payloads carry excerpts, not full summaries (2026-12-25).
      assert.equal(entry.summary, undefined);
      assert.equal(typeof entry.summaryExcerpt, "string");
      assert.doesNotMatch(entry.summaryExcerpt, /another patient/);
    }
    // Newest first.
    assert.equal(new Date(body.reports[0].createdAt).toISOString(), "2026-01-02T00:00:00.000Z");
  });

  test("rejects an unauthenticated request", async () => {
    setSession(null);
    const { POST } = await import("../../src/app/api/reports/getReports/route.ts");
    const response = await invoke(POST);
    assert.equal(response.status, 401);
    const body = await response.json();
    assert.equal(body.error, "Unauthorized");
  });

  test("an empty database is a successful empty list, not an error", async () => {
    setSession(ALICE);
    const { POST } = await import("../../src/app/api/reports/getReports/route.ts");
    const response = await invoke(POST);
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).reports, []);
  });
});

describe("schema behaviour against a real database", () => {
  test("timestamps and defaults are applied by the schema", async () => {
    setSession(ALICE);
    const created = await Report.create(report(ALICE));
    assert.ok(created.createdAt instanceof Date);
    assert.ok(created.updatedAt instanceof Date);
    assert.deepEqual(created.visualizations, []);
  });

  test("a report without its required fields is rejected", async () => {
    // `userId` and `summary` are required by the schema. This is the database
    // layer refusing, not application code validating.
    await assert.rejects(() => Report.create({ fileUrl: "https://example.invalid/x.pdf" }));
  });

  test("the tenant index is used, so a tenant query cannot scan every report", async () => {
    const indexes = Report.schema.indexes();
    const tenant = indexes.find(([fields]) => fields.userId === 1);
    assert.ok(tenant, "report queries filter on userId and need an index on it");
  });
});
