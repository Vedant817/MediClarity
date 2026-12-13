// Goal 6/7: per-user monthly AI budget fails closed at the cap.
process.env.AI_MONTHLY_CALL_CAP_PER_USER = "3";

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { MongoMemoryServer } from "mongodb-memory-server";
import mongoose from "mongoose";

let mongod;
let connectDB;
let consumeAiBudget, AiBudgetExceededError;

before(async () => {
  mongod = await MongoMemoryServer.create();
  process.env.MONGO_URI = mongod.getUri("mediclarity_aibudget");
  ({ default: connectDB } = await import("../../src/lib/db.ts"));
  ({ consumeAiBudget, AiBudgetExceededError } = await import("../../src/lib/ai-budget.ts"));
  await connectDB();
});

after(async () => {
  await mongoose.connection.dropDatabase().catch(() => {});
  await mongoose.disconnect().catch(() => {});
  await mongod?.stop();
});

test("consumes up to the cap then refuses; other users unaffected", async () => {
  await consumeAiBudget("user_budget_a", 2);
  await consumeAiBudget("user_budget_a", 1);
  await assert.rejects(consumeAiBudget("user_budget_a", 1), AiBudgetExceededError);
  await consumeAiBudget("user_budget_b", 3);
});
