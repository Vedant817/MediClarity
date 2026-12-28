// Clinical ordering guard (found in live QA 2026-12-29): red-flag
// triage escalation must NOT sit behind the Pro paywall. A free user
// describing chest pain gets emergency copy (deterministic, model-
// free), while non-emergency guidance stays Pro-gated (402).
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { MongoMemoryServer } from "mongodb-memory-server";
import mongoose from "mongoose";
import { setSession } from "./stubs/clerk-auth.mjs";

const USER = "user_triage_free";
let mongod, connectDB;

before(async () => {
  mongod = await MongoMemoryServer.create();
  process.env.MONGO_URI = mongod.getUri("mediclarity_triage_ent");
  ({ default: connectDB } = await import("../../src/lib/db.ts"));
  await connectDB();
  setSession(USER); // no Subscription row -> free entitlements
});

after(async () => {
  await mongoose.disconnect().catch(() => {});
  await mongod?.stop();
});

function post(body) {
  return import("../../src/app/api/triage/route.ts").then(({ POST }) =>
    POST(
      new Request("http://localhost/api/triage", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    ),
  );
}

test("red-flag symptoms escalate for free users (no paywall)", async () => {
  const res = await post({ symptoms: ["chest pain", "breathlessness"] });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.source, "deterministic-red-flag");
  assert.equal(body.urgency, "high");
  assert.match(JSON.stringify(body), /112|emergency/i);
  assert.match(body.disclaimer, /information only/i);
});

test("non-emergency guidance stays Pro-gated for free users", async () => {
  const res = await post({ symptoms: ["mild headache, occasional"] });
  assert.equal(res.status, 402);
  const body = await res.json();
  assert.match(body.error, /requires Pro/);
});
