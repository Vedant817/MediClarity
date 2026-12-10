// Route-level proof for the record tools: the real /api/chatbot/chat handler,
// a real database, the fixture LLM and seeded record data. Asserts which typed
// tools a question selects, that grounding sources name only the user's own
// reports, and that emergency/condition turns select none.
import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { MongoMemoryServer } from "mongodb-memory-server";
import mongoose from "mongoose";
import { setSession } from "./stubs/clerk-auth.mjs";

const USER = "user_chat_tools";
const OTHER = "user_chat_other";

let mongod;
let connectDB;
let Report;
let LabResult;
let Medication;
let Appointment;
let Subscription;
let Conversation;
let nextReportDate = 0;

before(async () => {
  mongod = await MongoMemoryServer.create();
  process.env.MONGO_URI = mongod.getUri("mediclarity_chat_tools");
  // The fixture chat model: deterministic, refuses production, never a vendor.
  process.env.ALLOW_DEVELOPMENT_FIXTURES = "true";
  ({ default: connectDB } = await import("../../src/lib/db.ts"));
  ({ default: Report } = await import("../../src/models/report.ts"));
  ({ default: LabResult } = await import("../../src/models/labResult.ts"));
  ({ default: Medication } = await import("../../src/models/medication.ts"));
  ({ default: Appointment } = await import("../../src/models/appointment.ts"));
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

beforeEach(async () => {
  for (const model of [Report, LabResult, Medication, Appointment, Conversation]) {
    await model.deleteMany({});
  }
  nextReportDate += 1;
  const oldReport = new mongoose.Types.ObjectId();
  const newReport = new mongoose.Types.ObjectId();
  await Report.collection.insertMany([
    {
      _id: oldReport,
      userId: USER,
      fileUrl: "https://example.invalid/old.pdf",
      summary: "old report about hba1c and glucose",
      ocr: "x",
      sourceLab: "Lab Old",
      createdAt: new Date(Date.UTC(2026, 0, 5)),
      updatedAt: new Date(),
    },
    {
      _id: newReport,
      userId: USER,
      fileUrl: "https://example.invalid/new.pdf",
      summary: "new report about thyroid",
      ocr: "x",
      sourceLab: "Lab New",
      createdAt: new Date(Date.UTC(2026, 3, 5)),
      updatedAt: new Date(),
    },
    {
      _id: new mongoose.Types.ObjectId(),
      userId: OTHER,
      fileUrl: "https://example.invalid/other.pdf",
      summary: "someone else private marker",
      ocr: "x",
      sourceLab: "Other Lab",
      createdAt: new Date(Date.UTC(2026, 2, 1)),
      updatedAt: new Date(),
    },
  ]);
  await LabResult.collection.insertMany([
    {
      userId: USER,
      reportId: oldReport,
      test: "HbA1c",
      canonicalName: "HbA1c",
      value: 7.9,
      unit: "%",
      ucumUnit: "%",
      refMin: 4,
      refMax: 5.6,
      flag: "high",
      date: new Date(Date.UTC(2026, 0, 5)),
      source: "ocr",
      original: { test: "HbA1c", value: 7.9, unit: "%" },
      referenceRangeSource: "lab_provided",
      normalization: {
        version: "v",
        aliasMatched: true,
        unitConverted: false,
        loincMapping: "curated_v1",
      },
    },
    {
      userId: USER,
      reportId: newReport,
      test: "HbA1c",
      canonicalName: "HbA1c",
      value: 7.1,
      unit: "%",
      ucumUnit: "%",
      refMin: 4,
      refMax: 5.6,
      flag: "high",
      date: new Date(Date.UTC(2026, 3, 5)),
      source: "ocr",
      original: { test: "HbA1c", value: 7.1, unit: "%" },
      referenceRangeSource: "lab_provided",
      normalization: {
        version: "v",
        aliasMatched: true,
        unitConverted: false,
        loincMapping: "curated_v1",
      },
    },
    {
      userId: OTHER,
      reportId: new mongoose.Types.ObjectId(),
      test: "HbA1c",
      canonicalName: "HbA1c",
      value: 99,
      unit: "%",
      flag: "high",
      date: new Date(Date.UTC(2026, 2, 1)),
      source: "ocr",
      original: { test: "HbA1c", value: 99, unit: "%" },
      referenceRangeSource: "not_provided",
      normalization: {
        version: "v",
        aliasMatched: true,
        unitConverted: false,
        loincMapping: "curated_v1",
      },
    },
  ]);
  await Medication.collection.insertMany([
    { userId: USER, name: "Metformin", dose: "500 mg", frequency: "twice daily", status: "active" },
  ]);
  await Appointment.collection.insertMany([
    {
      patientId: USER,
      providerId: "provider-one",
      appointmentType: "consultation",
      date: "2026-06-01",
      time: "10:30",
      reason: "follow up",
      status: "scheduled",
    },
  ]);
});

async function ask(message) {
  // The app initializes the session first; do the same.
  await Conversation.findOneAndUpdate(
    { userId: USER, kind: "records-chat", sessionId: "route-proof" },
    {
      $setOnInsert: {
        userId: USER,
        kind: "records-chat",
        sessionId: "route-proof",
        context: {},
        messages: [],
      },
    },
    { upsert: true, setDefaultsOnInsert: true },
  );
  const { POST } = await import("../../src/app/api/chatbot/chat/route.ts");
  const response = await POST(
    new Request("http://localhost/api/chatbot/chat", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sessionId: "route-proof", userMessage: message }),
    }),
  );
  assert.equal(response.status, 200, message);
  return response.json();
}

describe("record tools through the real chat route", () => {
  test("a count question selects count_reports", async () => {
    const body = await ask("how many reports do I have");
    assert.ok(body.tools.includes("count_reports"), JSON.stringify(body.tools));
    assert.equal(Object.hasOwn(body, "sources"), true);
  });

  test("a latest-value question selects latest_value and grounds in the user's report", async () => {
    const body = await ask("what is my latest HbA1c");
    assert.ok(body.tools.includes("latest_value"), JSON.stringify(body.tools));
    for (const source of body.sources) {
      assert.ok(["report", "medications", "appointments"].includes(source.type), source.type);
    }
    assert.ok(body.sources.some((source) => source.type === "report"));
    assert.ok(!JSON.stringify(body.sources).includes("Other Lab"));
    assert.ok(!JSON.stringify(body.sources).includes("private marker"));
  });

  test("a search question selects search_record", async () => {
    const body = await ask("when was my HbA1c high");
    assert.ok(body.tools.includes("search_record"), JSON.stringify(body.tools));
  });

  test("an appointment question selects next_appointment", async () => {
    const body = await ask("when is my next appointment");
    assert.ok(body.tools.includes("next_appointment"), JSON.stringify(body.tools));
  });

  test("emergency and condition turns select no tool", async () => {
    const emergency = await ask("I have chest pain");
    assert.deepEqual(emergency.tools, []);
    assert.match(emergency.reply, /112/);

    const condition = await ask("do I have cancer");
    assert.deepEqual(condition.tools, []);
    assert.match(condition.reply, /Not in report|not medical advice/i);
  });

  test("every turn is persisted as a user and assistant message", async () => {
    await ask("how many reports do I have");
    const conversation = await Conversation.findOne({
      userId: USER,
      sessionId: "route-proof",
    }).lean();
    assert.equal(conversation.messages.length, 2);
    assert.equal(conversation.messages[0].role, "user");
    assert.equal(conversation.messages[1].role, "assistant");
  });
});
