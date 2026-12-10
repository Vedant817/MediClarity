// P6 T6.2 — the paywall against a real database and the real route handlers:
// a free user with 2 reports gets 402/upgrade_required on trends and share, a
// Pro user gets 200. Identity is mocked at the Clerk boundary only.
import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { MongoMemoryServer } from "mongodb-memory-server";
import mongoose from "mongoose";
import { setSession } from "./stubs/clerk-auth.mjs";

const FREE_USER = "user_paywall_free";
const PRO_USER = "user_paywall_pro";

let mongod;
let connectDB;
let Report;
let Subscription;
let getEntitlements;

before(async () => {
  mongod = await MongoMemoryServer.create();
  process.env.MONGO_URI = mongod.getUri("mediclarity_paywall");
  ({ default: connectDB } = await import("../../src/lib/db.ts"));
  ({ default: Report } = await import("../../src/models/report.ts"));
  ({ default: Subscription } = await import("../../src/models/subscription.ts"));
  ({ getEntitlements } = await import("../../src/lib/entitlements.ts"));
  await connectDB();
});

after(async () => {
  await mongoose.connection.dropDatabase().catch(() => {});
  await mongoose.disconnect().catch(() => {});
  await mongod?.stop();
});

beforeEach(async () => {
  await Report.deleteMany({});
  await Subscription.deleteMany({});
});

async function seedReports(userId) {
  await Report.create([
    {
      userId,
      fileUrl: "https://example.invalid/one.pdf",
      summary: "first report",
      ocr: "x",
    },
    {
      userId,
      fileUrl: "https://example.invalid/two.pdf",
      summary: "second report",
      ocr: "x",
    },
  ]);
}

async function activatePro(userId) {
  await Subscription.create({
    userId,
    stripeCustomerId: `cus_${userId}`,
    stripeSubscriptionId: `sub_${userId}`,
    plan: "pro",
    status: "active",
    currentPeriodEnd: new Date(Date.now() + 86_400_000),
  });
}

function request(path, init) {
  return new Request(`http://localhost${path}`, init);
}

describe("entitlements", () => {
  test("a free record with 2 reports does not get trends, share or packet", async () => {
    await seedReports(FREE_USER);
    const entitlements = await getEntitlements(FREE_USER);
    assert.equal(entitlements.plan, "free");
    assert.equal(entitlements.trends, false);
    assert.equal(entitlements.share, false);
    assert.equal(entitlements.packet, false);
  });

  test("an active Pro subscription opens them", async () => {
    await activatePro(PRO_USER);
    const entitlements = await getEntitlements(PRO_USER);
    assert.equal(entitlements.plan, "pro");
    assert.equal(entitlements.trends, true);
    assert.equal(entitlements.share, true);
    assert.equal(entitlements.packet, true);
  });

  test("an expired subscription falls back to free", async () => {
    await Subscription.create({
      userId: PRO_USER,
      plan: "pro",
      status: "active",
      currentPeriodEnd: new Date(Date.now() - 1_000),
    });
    assert.equal((await getEntitlements(PRO_USER)).plan, "free");
  });
});

describe("the trends API", () => {
  test("free with 2 reports gets 402 upgrade_required", async () => {
    await seedReports(FREE_USER);
    setSession(FREE_USER);
    const { GET } = await import("../../src/app/api/labs/route.ts");
    const response = await GET(request("/api/labs"));
    assert.equal(response.status, 402);
    const body = await response.json();
    assert.equal(body.code, "upgrade_required");
    assert.equal(body.feature, "trends");
    assert.equal(body.upgradeUrl, "/pricing");
  });

  test("Pro gets 200", async () => {
    await activatePro(PRO_USER);
    setSession(PRO_USER);
    const { GET } = await import("../../src/app/api/labs/route.ts");
    const response = await GET(request("/api/labs"));
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).labs, []);
  });
});

describe("the share API", () => {
  test("free gets 402 upgrade_required", async () => {
    const report = await Report.create({
      userId: FREE_USER,
      fileUrl: "https://example.invalid/one.pdf",
      summary: "first",
      ocr: "x",
    });
    setSession(FREE_USER);
    const { POST } = await import("../../src/app/api/share/route.ts");
    const response = await POST(
      request("/api/share", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ reportId: String(report._id), expiresInDays: 7 }),
      }),
    );
    assert.equal(response.status, 402);
    assert.equal((await response.json()).feature, "share");
  });

  test("Pro gets 200 and a share URL", async () => {
    await activatePro(PRO_USER);
    const report = await Report.create({
      userId: PRO_USER,
      fileUrl: "https://example.invalid/one.pdf",
      summary: "first",
      ocr: "x",
    });
    setSession(PRO_USER);
    const { POST } = await import("../../src/app/api/share/route.ts");
    const response = await POST(
      request("/api/share", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ reportId: String(report._id), expiresInDays: 7 }),
      }),
    );
    assert.equal(response.status, 200);
    assert.match((await response.json()).url, /\/share\//);
  });
});
