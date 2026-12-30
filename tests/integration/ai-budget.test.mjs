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

test("ingest with withdrawn ai_processing consent returns coded 403 before processing", async () => {
  const { readFile } = await import("node:fs/promises");
  const { setSession } = await import("./stubs/clerk-auth.mjs");
  const { recordConsent } = await import("../../src/lib/consent.ts");
  const { default: Report } = await import("../../src/models/report.ts");
  await recordConsent("user_budget_gate", {
    kind: "ai_processing",
    granted: false,
    source: "api",
  });
  setSession("user_budget_gate");
  const { POST } = await import("../../src/app/api/reports/ingest/route.ts");
  const bytes = await readFile(new URL("../fixtures/born-digital-spans.pdf", import.meta.url));
  const form = new FormData();
  form.append("file", new File([bytes], "report.pdf", { type: "application/pdf" }));
  const res = await POST(
    new Request("http://localhost/api/reports/ingest", { method: "POST", body: form }),
  );
  assert.equal(res.status, 403);
  const body = await res.json();
  assert.equal(body.code, "AI_CONSENT_WITHDRAWN");
  assert.equal(await Report.countDocuments({ userId: "user_budget_gate" }), 0);
});

test("consumes up to the cap then refuses; other users unaffected", async () => {
  await consumeAiBudget("user_budget_a", 2);
  await consumeAiBudget("user_budget_a", 1);
  await assert.rejects(consumeAiBudget("user_budget_a", 1), AiBudgetExceededError);
  await consumeAiBudget("user_budget_b", 3);
});
