// P6 T6.10 -- the onboarding goal route against a real database.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { MongoMemoryServer } from "mongodb-memory-server";
import mongoose from "mongoose";
import { setSession } from "./stubs/clerk-auth.mjs";

let mongod;
let connectDB;
let UserPreference;

before(async () => {
  mongod = await MongoMemoryServer.create();
  process.env.MONGO_URI = mongod.getUri("mediclarity_onboarding");
  ({ default: connectDB } = await import("../../src/lib/db.ts"));
  ({ default: UserPreference } = await import("../../src/models/userPreference.ts"));
  await connectDB();
});

after(async () => {
  await mongoose.connection.dropDatabase().catch(() => {});
  await mongoose.disconnect().catch(() => {});
  await mongod?.stop();
});

function request(path, init) {
  return new Request(`http://localhost${path}`, init);
}

test("a goal is saved per user and validated", async () => {
  const { GET, POST } = await import("../../src/app/api/onboarding/route.ts");

  setSession("user_onboarding_a");
  const saved = await POST(
    request("/api/onboarding", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ goal: "track_condition" }),
    }),
  );
  assert.equal(saved.status, 200);
  assert.equal((await (await GET()).json()).goal, "track_condition");
  assert.equal(
    (await UserPreference.findOne({ userId: "user_onboarding_a" }).lean()).onboardingGoal,
    "track_condition",
  );

  // Another user sees their own (empty) goal.
  setSession("user_onboarding_b");
  assert.equal((await (await GET()).json()).goal, null);

  for (const body of [{ goal: "cure_me" }, {}, { goal: 42 }]) {
    const response = await POST(
      request("/api/onboarding", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    );
    assert.equal(response.status, 400, JSON.stringify(body));
  }

  setSession(null);
  assert.equal((await GET()).status, 401);
  assert.equal(
    (
      await POST(
        request("/api/onboarding", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ goal: "understand_one" }),
        }),
      )
    ).status,
    401,
  );
  setSession("user_onboarding_a");
});
