// B09 (reliability plan §11): expired voice conversation seeds are
// refused on load even before the TTL sweeper removes them, and a
// seed only ever loads for its owning user.
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { MongoMemoryServer } from "mongodb-memory-server";
import mongoose from "mongoose";

const USER = "user_seed_expiry";
const SESSION_ID = "123e4567-e89b-12d3-a456-426614174000";

let mongod;
let connectDB;
let VoiceConversationSeed;
let storeVoiceConversationSeed;
let loadVoiceConversationSeed;

before(async () => {
  mongod = await MongoMemoryServer.create();
  process.env.MONGO_URI = mongod.getUri("mediclarity_seed_expiry");
  ({ default: connectDB } = await import("../../src/lib/db.ts"));
  ({ VoiceConversationSeed } = await import("../../src/models/voiceConversationSeed.ts"));
  ({ storeVoiceConversationSeed, loadVoiceConversationSeed } =
    await import("../../src/lib/voice-conversation-seed.ts"));
  await connectDB();
  await VoiceConversationSeed.init();
});

after(async () => {
  await mongoose.connection.dropDatabase().catch(() => {});
  await mongoose.disconnect().catch(() => {});
  await mongod?.stop();
});

describe("voice seed expiry (B09)", () => {
  test("a fresh seed loads for its owner only", async () => {
    await storeVoiceConversationSeed({
      sessionId: SESSION_ID,
      userId: USER,
      turns: [{ role: "user", content: "What was my hemoglobin?" }],
    });
    const loaded = await loadVoiceConversationSeed(SESSION_ID, USER);
    assert.equal(loaded?.length, 1);
    assert.equal(await loadVoiceConversationSeed(SESSION_ID, "user_other"), undefined);
  });

  test("an expired seed is refused on load", async () => {
    await VoiceConversationSeed.updateOne(
      { _id: SESSION_ID },
      { $set: { expiresAt: new Date(Date.now() - 1000) } },
    );
    assert.equal(await loadVoiceConversationSeed(SESSION_ID, USER), undefined);
  });
});
