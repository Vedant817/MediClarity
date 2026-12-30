// F-SU-30 remainder: S3-backed chunk staging for resumable uploads.
// Real routes against memory Mongo + a local s3rver bucket, with
// STORAGE_PROVIDER=s3: bytes land in uploads/<sessionId>/<i>.part, no
// UploadChunk docs are written, assembly is byte-identical, DELETE
// releases the objects, and routing follows the stored session field
// across a provider flip. Plus fake-store assembly checks.
import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { MongoMemoryServer } from "mongodb-memory-server";
import mongoose from "mongoose";
import S3rver from "s3rver";
import { setSession } from "./stubs/clerk-auth.mjs";

const ALICE = "user_chunks3_alice";
const PORT = 9302;
const CHUNK = 65536;

let mongod;
let s3server;
let connectDB;
let UploadSession, UploadChunk;
let chunkObjectKey, s3ChunkObjectStore;

const pdfBytes = (n) =>
  Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.alloc(n - "%PDF-1.4\n".length).fill(7)]);

before(async () => {
  mongod = await MongoMemoryServer.create();
  process.env.MONGO_URI = mongod.getUri("mediclarity_chunks3");
  s3server = new S3rver({
    port: PORT,
    address: "127.0.0.1",
    silent: true,
    directory: ".local-fixtures/s3-chunk-integration",
    configureBuckets: [{ name: "mediclarity-test" }],
    allowMismatchedSignatures: true,
  });
  await s3server.run();
  process.env.STORAGE_PROVIDER = "s3";
  process.env.S3_ENDPOINT = `http://127.0.0.1:${PORT}`;
  process.env.S3_BUCKET = "mediclarity-test";
  process.env.S3_ACCESS_KEY_ID = "S3RVER";
  process.env.S3_SECRET_ACCESS_KEY = "S3RVER";
  process.env.S3_REGION = "us-east-1";
  ({ default: connectDB } = await import("../../src/lib/db.ts"));
  ({ UploadSession, UploadChunk } = await import("../../src/models/uploadSession.ts"));
  ({ chunkObjectKey, s3ChunkObjectStore } = await import("../../src/lib/storage.ts"));
  await connectDB();
});

after(async () => {
  delete process.env.STORAGE_PROVIDER;
  await mongoose.connection.dropDatabase().catch(() => {});
  await mongoose.disconnect().catch(() => {});
  await mongod?.stop();
  await s3server?.close();
});

beforeEach(async () => {
  process.env.STORAGE_PROVIDER = "s3";
  await Promise.all([UploadSession.deleteMany({}), UploadChunk.deleteMany({})]);
});

async function createSession(user, size, overrides = {}) {
  setSession(user);
  const { POST } = await import("../../src/app/api/uploads/sessions/route.ts");
  return POST(
    new Request("http://localhost/api/uploads/sessions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        filename: "report.pdf",
        mimeType: "application/pdf",
        size,
        chunkSize: CHUNK,
        ...overrides,
      }),
    }),
  );
}

async function putChunk(user, sessionId, index, bytes) {
  setSession(user);
  const { PUT } = await import("../../src/app/api/uploads/sessions/[id]/chunks/[index]/route.ts");
  return PUT(
    new Request(`http://localhost/api/uploads/sessions/${sessionId}/chunks/${index}`, {
      method: "PUT",
      headers: { "content-type": "application/octet-stream" },
      body: bytes,
    }),
    { params: Promise.resolve({ id: sessionId, index: String(index) }) },
  );
}

async function sessionRoute(user, method, sessionId) {
  setSession(user);
  const route = await import("../../src/app/api/uploads/sessions/[id]/route.ts");
  return route[method](
    new Request(`http://localhost/api/uploads/sessions/${sessionId}`, { method }),
    { params: Promise.resolve({ id: sessionId }) },
  );
}

async function putPdf(user, sessionId, bytes, chunkCount) {
  for (let i = 0; i < chunkCount; i++) {
    const res = await putChunk(user, sessionId, i, bytes.subarray(i * CHUNK, (i + 1) * CHUNK));
    assert.equal(res.status, 200, `chunk ${i} PUT`);
    await res.json();
  }
}

describe("s3 chunk staging", () => {
  test("create -> PUT -> complete assembles byte-identical; DELETE releases objects", async () => {
    const bytes = pdfBytes(70000);
    const createRes = await createSession(ALICE, bytes.length);
    assert.equal(createRes.status, 201);
    const { sessionId, chunkCount } = await createRes.json();
    assert.equal(chunkCount, 2);

    const stored = await UploadSession.findById(sessionId).lean();
    assert.equal(stored.storageBackend, "s3");

    await putPdf(ALICE, sessionId, bytes, 2);
    // Bytes are in the bucket, not in Mongo chunk docs.
    assert.equal(await UploadChunk.countDocuments({}), 0);
    assert.deepEqual(
      Buffer.from(await s3ChunkObjectStore.get(chunkObjectKey(sessionId, 0))),
      bytes.subarray(0, CHUNK),
    );
    assert.deepEqual(
      Buffer.from(await s3ChunkObjectStore.get(chunkObjectKey(sessionId, 1))),
      bytes.subarray(CHUNK),
    );

    const statusRes = await sessionRoute(ALICE, "GET", sessionId);
    assert.equal(statusRes.status, 200);
    assert.deepEqual((await statusRes.json()).received, [0, 1]);

    const completeRes = await sessionRoute(ALICE, "POST", sessionId);
    assert.equal(completeRes.status, 200);
    const { fileHash } = await completeRes.json();
    assert.equal(fileHash, createHash("sha256").update(bytes).digest("hex"));

    const { assembleUploadSession } = await import("../../src/lib/upload-session.ts");
    const assembled = await assembleUploadSession(sessionId, ALICE);
    assert.ok(assembled);
    assert.deepEqual(Buffer.from(assembled.bytes), bytes);

    const delRes = await sessionRoute(ALICE, "DELETE", sessionId);
    assert.equal(delRes.status, 200);
    assert.equal(await UploadSession.countDocuments({}), 0);
    assert.equal(await s3ChunkObjectStore.get(chunkObjectKey(sessionId, 0)), null);
    assert.equal(await s3ChunkObjectStore.get(chunkObjectKey(sessionId, 1)), null);
  });

  test("routing follows the stored field across a provider flip (both directions)", async () => {
    const bytes = pdfBytes(70000);

    // S3 session created + filled under s3, completed after flipping away.
    let createRes = await createSession(ALICE, bytes.length);
    const s3Id = (await createRes.json()).sessionId;
    await putPdf(ALICE, s3Id, bytes, 2);
    process.env.STORAGE_PROVIDER = "cloudinary";
    const s3Complete = await sessionRoute(ALICE, "POST", s3Id);
    assert.equal(s3Complete.status, 200, "s3 session completes from S3 after flip to cloudinary");
    await s3Complete.json();
    const s3Del = await sessionRoute(ALICE, "DELETE", s3Id);
    assert.equal(s3Del.status, 200);
    assert.equal(
      await s3ChunkObjectStore.get(chunkObjectKey(s3Id, 0)),
      null,
      "DELETE still releases S3 objects after the flip",
    );

    // Mongo session created + filled under cloudinary, completed after flipping to s3.
    createRes = await createSession(ALICE, bytes.length);
    const mongoId = (await createRes.json()).sessionId;
    assert.equal((await UploadSession.findById(mongoId).lean()).storageBackend, "mongo");
    await putPdf(ALICE, mongoId, bytes, 2);
    assert.equal(await UploadChunk.countDocuments({ sessionId: mongoId }), 2);
    process.env.STORAGE_PROVIDER = "s3";
    const mongoComplete = await sessionRoute(ALICE, "POST", mongoId);
    assert.equal(
      mongoComplete.status,
      200,
      "in-flight mongo session completes from Mongo after flip to s3",
    );
    await mongoComplete.json();
    assert.equal(await s3ChunkObjectStore.get(chunkObjectKey(mongoId, 0)), null);
  });

  test("size mismatch in s3 mode -> 422 and objects are released", async () => {
    const createRes = await createSession(ALICE, 70000);
    const { sessionId } = await createRes.json();
    await putChunk(ALICE, sessionId, 0, Buffer.from("%PDF-1.4\nshort"));
    await putChunk(ALICE, sessionId, 1, Buffer.from("tail"));
    assert.ok(await s3ChunkObjectStore.get(chunkObjectKey(sessionId, 0)));

    const res = await sessionRoute(ALICE, "POST", sessionId);
    assert.equal(res.status, 422);
    assert.equal((await res.json()).code, "UPLOAD_SIZE_MISMATCH");
    assert.equal(await UploadSession.countDocuments({}), 0);
    assert.equal(await s3ChunkObjectStore.get(chunkObjectKey(sessionId, 0)), null);
    assert.equal(await s3ChunkObjectStore.get(chunkObjectKey(sessionId, 1)), null);
  });

  test("assembly with an injected fake store: byte equality, missing part, legacy mongo", async () => {
    const { assembleUploadSession } = await import("../../src/lib/upload-session.ts");
    const part0 = Buffer.from("%PDF-1.4\n").subarray(0, 9);
    const part1 = Buffer.from([1, 2, 3, 4, 5]);

    const fakeData = new Map();
    let gets = 0;
    const fake = {
      async put(key, bytes) {
        fakeData.set(key, Buffer.from(bytes));
      },
      async get(key) {
        gets += 1;
        return fakeData.get(key) ?? null;
      },
      async deleteMany(keys) {
        for (const key of keys) fakeData.delete(key);
      },
    };

    const expiresAt = new Date(Date.now() + 60_000);
    const s3Session = await UploadSession.create({
      userId: ALICE,
      filename: "report.pdf",
      mimeType: "application/pdf",
      totalSize: part0.length + part1.length,
      chunkSize: CHUNK,
      chunkCount: 2,
      received: [0, 1],
      storageBackend: "s3",
      expiresAt,
    });
    const s3Id = String(s3Session._id);
    await fake.put(chunkObjectKey(s3Id, 0), part0);
    await fake.put(chunkObjectKey(s3Id, 1), part1);

    const assembled = await assembleUploadSession(s3Id, ALICE, fake);
    assert.ok(assembled);
    assert.deepEqual(Buffer.from(assembled.bytes), Buffer.concat([part0, part1]));

    // A missing part object makes the session incomplete, not corrupt bytes.
    fakeData.delete(chunkObjectKey(s3Id, 1));
    assert.equal(await assembleUploadSession(s3Id, ALICE, fake), null);

    // Legacy session (no s3 record): mongo bytes win, store untouched.
    const legacy = await UploadSession.create({
      userId: ALICE,
      filename: "report.pdf",
      mimeType: "application/pdf",
      totalSize: part0.length + part1.length,
      chunkSize: CHUNK,
      chunkCount: 2,
      received: [0, 1],
      expiresAt,
    });
    assert.equal(legacy.storageBackend, "mongo");
    await UploadChunk.create([
      { sessionId: legacy._id, userId: ALICE, index: 0, data: part0, expiresAt },
      { sessionId: legacy._id, userId: ALICE, index: 1, data: part1, expiresAt },
    ]);
    const getsBefore = gets;
    const legacyAssembled = await assembleUploadSession(String(legacy._id), ALICE, fake);
    assert.ok(legacyAssembled);
    assert.deepEqual(Buffer.from(legacyAssembled.bytes), Buffer.concat([part0, part1]));
    assert.equal(gets, getsBefore, "mongo assembly must not consult the object store");
  });

  test("retention sweep deletes expired s3 chunk objects then session docs", async () => {
    const { purgeExpiredUploadSessions } = await import("../../src/lib/retention.ts");
    const bytes = pdfBytes(70000);

    const expiredRes = await createSession(ALICE, bytes.length);
    assert.equal(expiredRes.status, 201);
    const { sessionId: expiredId } = await expiredRes.json();
    await putPdf(ALICE, expiredId, bytes, 2);
    await UploadSession.updateOne(
      { _id: expiredId },
      { $set: { expiresAt: new Date(Date.now() - 1000) } },
    );

    const freshRes = await createSession(ALICE, bytes.length);
    assert.equal(freshRes.status, 201);
    const { sessionId: freshId } = await freshRes.json();
    await putPdf(ALICE, freshId, bytes, 2);

    const result = await purgeExpiredUploadSessions({ now: new Date() });
    assert.equal(result.uploadSessionsDeleted, 1);
    assert.equal(result.uploadStorageFailures, 0);
    assert.equal(await UploadSession.findById(expiredId), null);
    assert.equal(await s3ChunkObjectStore.get(chunkObjectKey(expiredId, 0)), null);
    assert.equal(await s3ChunkObjectStore.get(chunkObjectKey(expiredId, 1)), null);
    assert.ok(await UploadSession.findById(freshId));
    assert.ok(await s3ChunkObjectStore.get(chunkObjectKey(freshId, 0)));
  });
});
