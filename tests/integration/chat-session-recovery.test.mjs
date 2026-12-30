// Wave-1 weak-network QA W1-04 -- GET /api/chatbot/session lets the web
// chat client recover its server-side conversation when the localStorage
// session id was lost (site-data clear / eviction): the newest records
// conversation WITH turns is adopted instead of minting a fresh, empty
// session over orphaned history.
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { MongoMemoryServer } from "mongodb-memory-server";
import mongoose from "mongoose";
import { setSession } from "./stubs/clerk-auth.mjs";

const USER = "user_chat_recovery";
const OTHER = "user_someone_else";

let mongod;
let connectDB;
let Conversation;

before(async () => {
  mongod = await MongoMemoryServer.create();
  process.env.MONGO_URI = mongod.getUri("mediclarity_chat_recovery");
  ({ default: connectDB } = await import("../../src/lib/db.ts"));
  ({ default: Conversation } = await import("../../src/models/conversation.ts"));
  await connectDB();
  setSession(USER);
});

after(async () => {
  await mongoose.connection.dropDatabase().catch(() => {});
  await mongoose.disconnect().catch(() => {});
  await mongod?.stop();
});

beforeEach(async () => {
  await Conversation.deleteMany({});
  setSession(USER);
});

function turn(content) {
  return { role: "user", content, timestamp: new Date() };
}

async function seed({ userId = USER, sessionId, messages = [], updatedAt }) {
  await Conversation.collection.insertOne({
    userId,
    kind: "records-chat",
    sessionId,
    messages,
    createdAt: updatedAt,
    updatedAt,
  });
}

test("adopts the newest conversation that actually has turns", async () => {
  const { GET } = await import("../../src/app/api/chatbot/session/route.ts");
  const older = new Date("2026-12-30T10:00:00Z");
  const newer = new Date("2026-12-31T10:00:00Z");
  await seed({
    sessionId: "sess-with-history",
    messages: [turn("what is my hemoglobin?")],
    updatedAt: older,
  });
  // A later, deliberately-new empty chat must not shadow the history.
  await seed({ sessionId: "sess-empty-newer", messages: [], updatedAt: newer });

  const res = await GET();
  assert.equal(res.status, 200);
  assert.equal((await res.json()).sessionId, "sess-with-history");
});

test("returns null when no conversation has turns", async () => {
  const { GET } = await import("../../src/app/api/chatbot/session/route.ts");
  await seed({
    sessionId: "sess-empty",
    messages: [],
    updatedAt: new Date("2026-12-31T10:00:00Z"),
  });

  const res = await GET();
  assert.equal(res.status, 200);
  assert.equal((await res.json()).sessionId, null);
});

test("never adopts another tenant's conversation", async () => {
  const { GET } = await import("../../src/app/api/chatbot/session/route.ts");
  await seed({
    userId: OTHER,
    sessionId: "sess-theirs",
    messages: [turn("their private question")],
    updatedAt: new Date("2026-12-31T12:00:00Z"),
  });
  await seed({
    sessionId: "sess-mine",
    messages: [turn("my question")],
    updatedAt: new Date("2026-12-30T12:00:00Z"),
  });

  const res = await GET();
  assert.equal(res.status, 200);
  assert.equal((await res.json()).sessionId, "sess-mine");
});

test("unauthenticated requests get 401", async () => {
  const { GET } = await import("../../src/app/api/chatbot/session/route.ts");
  setSession(null);
  const res = await GET();
  assert.equal(res.status, 401);
});
