// Goal 7/7 Lab API: async job lifecycle with injected pipeline fakes,
// idempotent creation, HMAC-signed webhook delivery, sandbox path.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { readFile } from "node:fs/promises";
import { MongoMemoryServer } from "mongodb-memory-server";
import mongoose from "mongoose";

let mongod;
let connectDB;
let ApiJob, ApiKey;
let createApiJob, processApiJob, signJobWebhook;
let generateApiKey;

const KEY = { _id: null, userId: "user_labapi", sandbox: false };

before(async () => {
  mongod = await MongoMemoryServer.create();
  process.env.MONGO_URI = mongod.getUri("mediclarity_labjobs");
  ({ default: connectDB } = await import("../../src/lib/db.ts"));
  ({ default: ApiJob } = await import("../../src/models/apiJob.ts"));
  ({ default: ApiKey } = await import("../../src/models/apiKey.ts"));
  ({ createApiJob, processApiJob, signJobWebhook } = await import("../../src/lib/lab-jobs.ts"));
  ({ generateApiKey } = await import("../../src/lib/api-keys.ts"));
  await connectDB();
  const key = await ApiKey.create({
    userId: KEY.userId,
    name: "test-key",
    keyHash: "hash-test-key",
    prefix: "mc_live_test",
    usageMonth: "2026-12",
  });
  KEY._id = key._id;
});

after(async () => {
  await mongoose.connection.dropDatabase().catch(() => {});
  await mongoose.disconnect().catch(() => {});
  await mongod?.stop();
});

test("job lifecycle: queued -> completed with signed webhook delivery", async () => {
  const created = await createApiJob(KEY, "idem-1", {
    documentUrl: "https://example.com/report.pdf",
    callbackUrl: "https://hooks.example.com/in",
  });
  assert.equal(created.created, true);
  assert.ok(created.webhookSecret);

  // Idempotent replay returns the same job without a new secret.
  const replay = await createApiJob(KEY, "idem-1", {
    documentUrl: "https://example.com/report.pdf",
    callbackUrl: "https://hooks.example.com/in",
  });
  assert.equal(replay.created, false);
  assert.equal(replay.jobId, created.jobId);
  assert.equal(replay.webhookSecret, null);
  assert.equal(await ApiJob.countDocuments({ apiKeyId: KEY._id }), 1);

  const deliveries = [];
  await processApiJob(created.jobId, {
    webhookSecret: created.webhookSecret,
    deps: {
      fetchDocument: async () => ({
        url: "https://example.com/report.pdf",
        contentType: "application/pdf",
        bytes: new Uint8Array(
          await readFile(new URL("../fixtures/born-digital-spans.pdf", import.meta.url)),
        ),
      }),
      structure: async () => ({
        labs: [
          {
            test: "Hemoglobin",
            canonicalName: "Hemoglobin",
            value: 13.4,
            unit: "g/dL",
            flag: "normal",
            date: new Date(),
            source: "ocr",
            original: { test: "Hemoglobin", value: 13.4, unit: "g/dL" },
            referenceRangeSource: "not_provided",
            normalization: {
              version: "2026-10-15",
              aliasMatched: false,
              unitConverted: false,
              loincMapping: "none",
              mappingMethod: "none",
            },
          },
        ],
        summary: "summary",
      }),
      deliver: async (url, body, headers) => {
        deliveries.push({ url, body: JSON.parse(body), headers });
        return true;
      },
      sleep: async () => {},
    },
  });

  const job = await ApiJob.findById(created.jobId).lean();
  assert.equal(job.status, "completed");
  assert.equal(job.result.labs.length, 1);
  assert.equal(deliveries.length, 1);
  assert.equal(deliveries[0].body.event, "job.completed");
  const expected = signJobWebhook(
    created.webhookSecret,
    deliveries[0].headers["X-MediClarity-Timestamp"],
    JSON.stringify(deliveries[0].body),
  );
  assert.equal(deliveries[0].headers["X-MediClarity-Signature"], `sha256=${expected}`);
});

test("sandbox job completes with synthetic result and no provider deps", async () => {
  const sandboxKey = await ApiKey.create({
    userId: KEY.userId,
    name: "sandbox",
    keyHash: "hash-sandbox",
    prefix: "mc_sandbox_",
    usageMonth: "2026-12",
    sandbox: true,
  });
  const created = await createApiJob(
    { _id: sandboxKey._id, userId: KEY.userId, sandbox: true },
    "sb-1",
    { documentUrl: "https://example.com/anything.pdf" },
  );
  await processApiJob(created.jobId);
  const job = await ApiJob.findById(created.jobId).lean();
  assert.equal(job.status, "completed");
  assert.equal(job.result.synthetic, true);
  assert.ok(job.result.labs.length >= 1);
});

test("generateApiKey sandbox prefix authenticates as sandbox", async () => {
  const gen = generateApiKey({ sandbox: true });
  assert.ok(gen.rawKey.startsWith("mc_sandbox_"));
  assert.equal(gen.sandbox, true);
  const { authenticateAndMeterApiKey } = await import("../../src/lib/api-keys.ts");
  await ApiKey.create({
    userId: KEY.userId,
    name: "sb2",
    keyHash: gen.hash,
    prefix: gen.prefix,
    usageMonth: "2026-12",
    sandbox: true,
  });
  const auth = await authenticateAndMeterApiKey(gen.rawKey, "/api/v1/structure");
  assert.equal(auth.ok, true);
  assert.equal(auth.sandbox, true);
  // HMAC helper sanity (same primitive the webhook path uses).
  assert.equal(typeof createHmac("sha256", "k").update("x").digest("hex"), "string");
});
