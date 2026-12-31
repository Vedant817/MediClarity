// AI01–AI03 (reliability plan §5.3): evidence per answer persisted
// with the message, honest search coverage, explicit report-picker
// scoping, and a deterministic latest-value answer that never calls
// the model. Real route handler + real DB; fixture LLM for any path
// that still reaches the model.
import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { MongoMemoryServer } from "mongodb-memory-server";
import mongoose from "mongoose";
import { setSession } from "./stubs/clerk-auth.mjs";

const USER = "user_chat_evidence";

let mongod;
let connectDB;
let Report;
let LabResult;
let Subscription;
let Conversation;
let olderId;
let newerId;
let olderLabId;
let newerLabId;

before(async () => {
  mongod = await MongoMemoryServer.create();
  process.env.MONGO_URI = mongod.getUri("mediclarity_chat_evidence");
  process.env.ALLOW_DEVELOPMENT_FIXTURES = "true";
  ({ default: connectDB } = await import("../../src/lib/db.ts"));
  ({ default: Report } = await import("../../src/models/report.ts"));
  ({ default: LabResult } = await import("../../src/models/labResult.ts"));
  ({ default: Subscription } = await import("../../src/models/subscription.ts"));
  ({ default: Conversation } = await import("../../src/models/conversation.ts"));
  await connectDB();
  setSession(USER);
  await Subscription.create({
    userId: USER,
    plan: "pro",
    status: "active",
    currentPeriodEnd: new Date(Date.now() + 86_400_000),
  });
});

after(async () => {
  await mongoose.connection.dropDatabase().catch(() => {});
  await mongoose.disconnect().catch(() => {});
  await mongod?.stop();
});

function labRow(reportId, value, date, extra = {}) {
  return {
    userId: USER,
    reportId,
    test: "HbA1c",
    canonicalName: "HbA1c",
    value,
    unit: "%",
    ucumUnit: "%",
    refMin: 4,
    refMax: 5.6,
    flag: "high",
    date: new Date(date),
    source: "ocr",
    original: { test: "HbA1c", value, unit: "%" },
    referenceRangeSource: "lab_provided",
    normalization: {
      version: "v",
      aliasMatched: true,
      unitConverted: false,
      loincMapping: "curated_v1",
    },
    ...extra,
  };
}

beforeEach(async () => {
  for (const model of [Report, LabResult, Conversation]) {
    await model.deleteMany({});
  }
  olderId = new mongoose.Types.ObjectId();
  newerId = new mongoose.Types.ObjectId();
  olderLabId = new mongoose.Types.ObjectId();
  newerLabId = new mongoose.Types.ObjectId();
  await Report.collection.insertMany([
    {
      _id: olderId,
      userId: USER,
      fileUrl: "https://example.invalid/old.pdf",
      summary: "old report",
      ocr: "x",
      sourceLab: "Lab Old",
      reportDate: new Date(Date.UTC(2026, 0, 5)),
      createdAt: new Date(Date.UTC(2026, 0, 5)),
      updatedAt: new Date(),
    },
    {
      _id: newerId,
      userId: USER,
      fileUrl: "https://example.invalid/new.pdf",
      summary: "new report",
      ocr: "x",
      sourceLab: "Lab New",
      reportDate: new Date(Date.UTC(2026, 3, 5)),
      createdAt: new Date(Date.UTC(2026, 3, 5)),
      updatedAt: new Date(),
    },
  ]);
  await LabResult.collection.insertMany([
    { _id: olderLabId, ...labRow(olderId, 6.9, Date.UTC(2026, 0, 5)) },
    {
      _id: newerLabId,
      ...labRow(newerId, 7.4, Date.UTC(2026, 3, 5), {
        sourceSpan: { page: 2, x: 40, y: 120, w: 200, h: 12, quote: "HbA1c 7.4 %" },
      }),
    },
  ]);
  await Conversation.findOneAndUpdate(
    { userId: USER, kind: "records-chat", sessionId: "evidence-proof" },
    {
      $setOnInsert: {
        userId: USER,
        kind: "records-chat",
        sessionId: "evidence-proof",
        context: {},
        messages: [],
      },
    },
    { upsert: true, setDefaultsOnInsert: true },
  );
});

async function ask(message, extra = {}) {
  const { POST } = await import("../../src/app/api/chatbot/chat/route.ts");
  const response = await POST(
    new Request("http://localhost/api/chatbot/chat", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sessionId: "evidence-proof", userMessage: message, ...extra }),
    }),
  );
  assert.equal(response.status, 200, message);
  return response.json();
}

describe("chat evidence, coverage and deterministic answers (AI01–AI03)", () => {
  test("latest-value ask answers deterministically with persisted evidence", async () => {
    const body = await ask("what is my latest HbA1c");
    assert.ok(body.tools.includes("latest_value"), JSON.stringify(body.tools));
    assert.match(body.reply, /7\.4/);
    assert.equal(body.evidence.length >= 1, true);
    const hit = body.evidence.find((e) => e.labId === String(newerLabId));
    assert.ok(hit, JSON.stringify(body.evidence));
    assert.equal(hit.page, 2);
    assert.equal(hit.reportId, String(newerId));
    assert.equal(body.coverage.reportsSearched >= 1, true);

    const stored = await Conversation.findOne({ sessionId: "evidence-proof" }).lean();
    const assistant = stored.messages.at(-1);
    assert.equal(assistant.role, "assistant");
    assert.equal(assistant.evidence[0].labId, String(newerLabId));
    assert.equal(assistant.coverage.reportsSearched, body.coverage.reportsSearched);
  });

  test("report picker scopes evidence to the selected report only", async () => {
    const body = await ask("what is my latest HbA1c", { reportIds: [String(olderId)] });
    assert.match(body.reply, /6\.9/);
    assert.equal(body.coverage.reportsSearched, 1);
    assert.ok(body.evidence.every((e) => e.reportId === String(olderId)));
  });

  test("coverage discloses truncation past the context limit", async () => {
    const extra = Array.from({ length: 85 }, (_, i) =>
      labRow(newerId, 6 + (i % 20) / 10, Date.UTC(2026, 3, 5) + i * 86_400_000),
    );
    await LabResult.collection.insertMany(extra);
    const body = await ask("what is my latest HbA1c");
    assert.equal(body.coverage.truncated, true);
    assert.equal(body.coverage.labsSearched, 80);
  });
});
