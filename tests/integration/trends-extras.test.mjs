// T07/T08 (reliability plan §5.2): patient annotations and series
// pins — tenant-scoped, strict input, no medical interpretation.
import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { MongoMemoryServer } from "mongodb-memory-server";
import mongoose from "mongoose";
import { setSession } from "./stubs/clerk-auth.mjs";

const USER = "user_extras";
const OTHER = "user_extras_other";
const KEY = "HbA1c::%::MC-HBA1C";

let mongod;
let connectDB;
let TrendAnnotation;
let UserPreference;

before(async () => {
  mongod = await MongoMemoryServer.create();
  process.env.MONGO_URI = mongod.getUri("mediclarity_trends_extras");
  ({ default: connectDB } = await import("../../src/lib/db.ts"));
  ({ default: TrendAnnotation } = await import("../../src/models/trendAnnotation.ts"));
  ({ default: UserPreference } = await import("../../src/models/userPreference.ts"));
  await connectDB();
});

after(async () => {
  await mongoose.connection.dropDatabase().catch(() => {});
  await mongoose.disconnect().catch(() => {});
  await mongod?.stop();
});

beforeEach(async () => {
  await TrendAnnotation.deleteMany({});
  await UserPreference.deleteMany({});
});

const json = (path, init) =>
  new Request(`http://localhost${path}`, {
    headers: { "content-type": "application/json" },
    ...init,
  });

describe("trend annotations (T07)", () => {
  test("create, list and delete round-trip within the owner scope", async () => {
    setSession(USER);
    const { GET, POST, DELETE } = await import("../../src/app/api/trends/annotations/route.ts");
    const created = await POST(
      json("/api/trends/annotations", {
        method: "POST",
        body: JSON.stringify({
          seriesKey: KEY,
          day: "2026-03-15",
          text: "Started metformin today",
        }),
      }),
    );
    assert.equal(created.status, 201);
    const { id } = await created.json();

    const listed = await (
      await GET(json(`/api/trends/annotations?seriesKey=${encodeURIComponent(KEY)}`))
    ).json();
    assert.equal(listed.annotations.length, 1);
    assert.equal(listed.annotations[0].text, "Started metformin today");

    setSession(OTHER);
    const foreign = await (
      await GET(json(`/api/trends/annotations?seriesKey=${encodeURIComponent(KEY)}`))
    ).json();
    assert.deepEqual(foreign.annotations, []);
    const foreignDelete = await DELETE(
      json(`/api/trends/annotations?id=${id}`, { method: "DELETE" }),
    );
    assert.equal(foreignDelete.status, 404);

    setSession(USER);
    assert.equal(
      (await DELETE(json(`/api/trends/annotations?id=${id}`, { method: "DELETE" }))).status,
      200,
    );
    const afterDelete = await (
      await GET(json(`/api/trends/annotations?seriesKey=${encodeURIComponent(KEY)}`))
    ).json();
    assert.deepEqual(afterDelete.annotations, []);
  });

  test("invalid calendar days and oversized text are rejected", async () => {
    setSession(USER);
    const { POST } = await import("../../src/app/api/trends/annotations/route.ts");
    const badDay = await POST(
      json("/api/trends/annotations", {
        method: "POST",
        body: JSON.stringify({ seriesKey: KEY, day: "2026-02-30", text: "x" }),
      }),
    );
    assert.equal(badDay.status, 400);
    const longText = await POST(
      json("/api/trends/annotations", {
        method: "POST",
        body: JSON.stringify({ seriesKey: KEY, day: "2026-02-28", text: "x".repeat(281) }),
      }),
    );
    assert.equal(longText.status, 400);
  });
});

describe("series pins (T08)", () => {
  test("pin is idempotent, unpin removes, and pins are per-user", async () => {
    setSession(USER);
    const { GET, POST, DELETE } = await import("../../src/app/api/trends/pins/route.ts");
    const pin = (key) =>
      POST(json("/api/trends/pins", { method: "POST", body: JSON.stringify({ seriesKey: key }) }));
    assert.equal((await pin(KEY)).status, 200);
    const again = await (await pin(KEY)).json();
    assert.deepEqual(again.pinnedSeriesKeys, [KEY], "double-pin must not duplicate");

    assert.equal((await pin("Glucose::mg/dL::1558-6")).status, 200);
    const listed = await (await GET()).json();
    assert.deepEqual([...listed.pinnedSeriesKeys].sort(), [KEY, "Glucose::mg/dL::1558-6"].sort());

    setSession(OTHER);
    assert.deepEqual((await (await GET()).json()).pinnedSeriesKeys, []);

    setSession(USER);
    await DELETE(
      json("/api/trends/pins", { method: "DELETE", body: JSON.stringify({ seriesKey: KEY }) }),
    );
    assert.deepEqual((await (await GET()).json()).pinnedSeriesKeys, ["Glucose::mg/dL::1558-6"]);
  });
});
