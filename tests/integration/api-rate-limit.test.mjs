// The Lab API rate limit against a real database: a token bucket can never
// admit more than its capacity in a rolling minute, refills over time, and
// leaves the monthly quota check intact.
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { MongoMemoryServer } from "mongodb-memory-server";
import mongoose from "mongoose";

let mongod;
let connectDB;
let ApiKey;
let ApiRateBucket;
let authenticateAndMeterApiKey;
let generateApiKey;

before(async () => {
  mongod = await MongoMemoryServer.create();
  process.env.MONGO_URI = mongod.getUri("mediclarity_rate_limit");
  ({ default: connectDB } = await import("../../src/lib/db.ts"));
  ({ default: ApiKey } = await import("../../src/models/apiKey.ts"));
  ({ default: ApiRateBucket } = await import("../../src/models/apiRateBucket.ts"));
  ({ authenticateAndMeterApiKey, generateApiKey } = await import("../../src/lib/api-keys.ts"));
  await connectDB();
  await ApiKey.init();
  await ApiRateBucket.init();
});

after(async () => {
  await mongoose.connection.dropDatabase().catch(() => {});
  await mongoose.disconnect().catch(() => {});
  await mongod?.stop();
});

beforeEach(async () => {
  await ApiKey.deleteMany({});
  await ApiRateBucket.deleteMany({});
});

async function makeKey(quota = 2000) {
  const generated = generateApiKey();
  await ApiKey.create({
    userId: "user_rate",
    name: "bench",
    keyHash: generated.hash,
    prefix: generated.prefix,
    quota,
    usageMonth: new Date().toISOString().slice(0, 7),
  });
  return generated.rawKey;
}

test("concurrent requests never exceed the per-minute capacity", async () => {
  const rawKey = await makeKey();
  const results = await Promise.all(
    Array.from({ length: 25 }, () => authenticateAndMeterApiKey(rawKey, "/api/v1/structure")),
  );
  const admitted = results.filter((result) => result.ok).length;
  const limited = results.filter((result) => !result.ok && result.status === 429).length;
  assert.equal(admitted, 10, "exactly the capacity is admitted");
  assert.equal(limited, 15);
  // The bucket is empty, so an immediate retry is refused...
  assert.equal((await authenticateAndMeterApiKey(rawKey, "/api/v1/structure")).ok, false);
});

test("tokens refill with elapsed time", async () => {
  const rawKey = await makeKey();
  for (let index = 0; index < 10; index += 1) {
    assert.equal((await authenticateAndMeterApiKey(rawKey, "/api/v1/structure")).ok, true);
  }
  assert.equal((await authenticateAndMeterApiKey(rawKey, "/api/v1/structure")).ok, false);
  // One minute later the bucket is full again.
  await ApiRateBucket.updateOne(
    { endpoint: "/api/v1/structure" },
    { $set: { tokens: 0, updatedAt: new Date(Date.now() - 61_000) } },
  );
  assert.equal((await authenticateAndMeterApiKey(rawKey, "/api/v1/structure")).ok, true);
});

test("the monthly quota still caps usage after the rate check", async () => {
  const rawKey = await makeKey(1);
  assert.equal((await authenticateAndMeterApiKey(rawKey, "/api/v1/structure")).ok, true);
  const second = await authenticateAndMeterApiKey(rawKey, "/api/v1/structure");
  assert.equal(second.ok, false);
  assert.equal(second.status, 429);
  assert.match(second.error, /Monthly quota/);
});

test("an unknown key is rejected before any bucket is written", async () => {
  const result = await authenticateAndMeterApiKey(`mc_live_${"x".repeat(43)}`, "/api/v1/structure");
  assert.equal(result.ok, false);
  assert.equal(result.status, 401);
  assert.equal(await ApiRateBucket.countDocuments({}), 0);
});
