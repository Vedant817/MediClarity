// T5.8: usage ledger writes + cost-per-report/job rollups against an
// in-memory Mongo. Environment rates are injected via LLM_COST_RATES_JSON
// in the harness env; the module caches parsed rates on first use, so
// set it before importing llm-usage.
process.env.LLM_COST_RATES_JSON = JSON.stringify({
  "test-model": { inputPerMTokUsd: 0.1, outputPerMTokUsd: 0.5 },
});

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { MongoMemoryServer } from "mongodb-memory-server";
import mongoose from "mongoose";

let mongod;
let connectDB;
let LlmUsageRecord;
let recordLlmUsage, setLlmUsageContext, getCostForReport, getCostForJob, getUsageTotalsSince;

const META = { task: "summary", model: "test-model", promptVersion: "summary-v1" };
const resp = (input_tokens, output_tokens) => ({
  content: "ok",
  usage_metadata: { input_tokens, output_tokens },
});

before(async () => {
  mongod = await MongoMemoryServer.create();
  process.env.MONGO_URI = mongod.getUri("mediclarity_llm_usage");
  ({ default: connectDB } = await import("../../src/lib/db.ts"));
  ({ default: LlmUsageRecord } = await import("../../src/models/llmUsage.ts"));
  ({ recordLlmUsage, setLlmUsageContext, getCostForReport, getCostForJob, getUsageTotalsSince } =
    await import("../../src/lib/llm-usage.ts"));
  await connectDB();
});

after(async () => {
  await mongoose.disconnect().catch(() => {});
  await mongod?.stop();
});

test("records usage with ALS attribution and rolls up per report", async () => {
  setLlmUsageContext({ userId: "user_cost", reportId: "report-1" });
  assert.equal(await recordLlmUsage(META, resp(1000, 200)), true);
  assert.equal(await recordLlmUsage(META, resp(500, 100)), true);
  // No-usage responses (fixtures) write nothing.
  assert.equal(await recordLlmUsage(META, { content: "fixture" }), false);
  assert.equal(await LlmUsageRecord.countDocuments({}), 2);

  const totals = await getCostForReport("report-1");
  assert.deepEqual(totals, {
    records: 2,
    inputTokens: 1500,
    outputTokens: 300,
    costUsdMicro: 300, // (1000+500)*0.1 + (200+100)*0.5 = 150 + 150
    unpricedRecords: 0,
  });
  const row = await LlmUsageRecord.findOne({ reportId: "report-1" }).lean();
  assert.equal(row.userId, "user_cost");
  assert.equal(row.task, "summary");
});

test("unpriced model yields null rollup cost, tokens still counted", async () => {
  setLlmUsageContext({ userId: "user_cost", jobId: "job-9", reportId: null });
  assert.equal(await recordLlmUsage({ ...META, model: "mystery/model" }, resp(10, 5)), true);
  const totals = await getCostForJob("job-9");
  assert.equal(totals.records, 1);
  assert.equal(totals.inputTokens, 10);
  assert.equal(totals.costUsdMicro, null);
  assert.equal(totals.unpricedRecords, 1);
});

test("global totals since a date aggregate all records", async () => {
  const totals = await getUsageTotalsSince(new Date(0));
  assert.equal(totals.records, 3);
  assert.equal(totals.costUsdMicro, null); // one unpriced record poisons the sum honestly
  assert.equal(totals.unpricedRecords, 1);
});
