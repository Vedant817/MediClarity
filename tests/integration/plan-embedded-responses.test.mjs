// Perf regression guard (F-SU-164): meds and settings pages used to
// fetch all of /api/user-data just for `plan` (meds) or plan+quota
// (settings). The plan/quota now ride those pages' own GET
// responses; pin the shapes so a refactor cannot silently send the
// pages back to the dashboard fan-out.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { MongoMemoryServer } from "mongodb-memory-server";
import mongoose from "mongoose";
import { setSession } from "./stubs/clerk-auth.mjs";

const PRO = "user_plan_pro";
const FREE = "user_plan_free";
let mongod, connectDB, Subscription;

before(async () => {
  mongod = await MongoMemoryServer.create();
  process.env.MONGO_URI = mongod.getUri("mediclarity_plan_embedded");
  ({ default: connectDB } = await import("../../src/lib/db.ts"));
  ({ default: Subscription } = await import("../../src/models/subscription.ts"));
  await connectDB();
  await Subscription.create({
    userId: PRO,
    plan: "pro",
    status: "active",
    currentPeriodEnd: new Date(Date.now() + 86_400_000),
  });
  setSession(PRO);
});

after(async () => {
  await mongoose.disconnect().catch(() => {});
  await mongod?.stop();
});

test("GET /api/meds embeds the viewer's plan", async () => {
  const { GET } = await import("../../src/app/api/meds/route.ts");
  setSession(PRO);
  const proRes = await GET(new Request("http://localhost/api/meds"));
  assert.equal(proRes.status, 200);
  assert.equal((await proRes.json()).plan, "pro");

  setSession(FREE);
  const freeRes = await GET(new Request("http://localhost/api/meds"));
  assert.equal(freeRes.status, 200);
  assert.equal((await freeRes.json()).plan, "free");
  setSession(PRO);
});

test("GET /api/settings embeds plan + reportQuota alongside preferences", async () => {
  const { GET } = await import("../../src/app/api/settings/route.ts");
  setSession(PRO);
  const proRes = await GET();
  assert.equal(proRes.status, 200);
  const proBody = await proRes.json();
  assert.equal(proBody.plan, "pro");
  assert.equal(proBody.reportQuota.limit, null);
  assert.ok(proBody.preferences, "preferences still present");

  setSession(FREE);
  const freeBody = await (await GET()).json();
  assert.equal(freeBody.plan, "free");
  assert.equal(typeof freeBody.reportQuota.used, "number");
  assert.equal(typeof freeBody.reportQuota.limit, "number");
  setSession(PRO);
});
