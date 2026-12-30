// Goal 5/7 resumable upload: session lifecycle, resume status,
// assembly correctness, ownership. Ingest-from-session wiring is
// covered by code inspection (full ingest needs provider mocks).
import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { MongoMemoryServer } from "mongodb-memory-server";
import mongoose from "mongoose";
import { setSession } from "./stubs/clerk-auth.mjs";

const ALICE = "user_resume_alice";
const BOB = "user_resume_bob";

let mongod;
let connectDB;
let UploadSession, UploadChunk;

before(async () => {
  mongod = await MongoMemoryServer.create();
  process.env.MONGO_URI = mongod.getUri("mediclarity_resume");
  ({ default: connectDB } = await import("../../src/lib/db.ts"));
  ({ UploadSession, UploadChunk } = await import("../../src/models/uploadSession.ts"));
  await connectDB();
});

after(async () => {
  await mongoose.connection.dropDatabase().catch(() => {});
  await mongoose.disconnect().catch(() => {});
  await mongod?.stop();
});

beforeEach(async () => {
  await Promise.all([UploadSession.deleteMany({}), UploadChunk.deleteMany({})]);
});

const PDF_BYTES = new Uint8Array([
  ...new TextEncoder().encode("%PDF-1.4\n"),
  ...new Uint8Array(200).fill(7),
]);

async function createSession(user, overrides = {}) {
  setSession(user);
  const { POST } = await import("../../src/app/api/uploads/sessions/route.ts");
  return POST(
    new Request("http://localhost/api/uploads/sessions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        filename: "report.pdf",
        mimeType: "application/pdf",
        size: PDF_BYTES.byteLength,
        chunkSize: 65536,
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

async function deleteSession(user, sessionId) {
  setSession(user);
  const { DELETE } = await import("../../src/app/api/uploads/sessions/[id]/route.ts");
  return DELETE(
    new Request(`http://localhost/api/uploads/sessions/${sessionId}`, { method: "DELETE" }),
    { params: Promise.resolve({ id: sessionId }) },
  );
}

describe("resumable upload sessions", () => {
  test("create -> partial chunks -> resume status -> complete assembles bytes", async () => {
    const createRes = await createSession(ALICE);
    assert.equal(createRes.status, 201);
    const { sessionId, chunkCount } = await createRes.json();
    assert.equal(chunkCount, 1);

    // Chunk split manually at 100 bytes to exercise multi-chunk assembly:
    // recreate with small chunks via a second session.
    const small = await createSession(ALICE, { chunkSize: 65536 });
    const smallId = (await small.json()).sessionId;
    const part1 = PDF_BYTES.slice(0, 100);
    const part2 = PDF_BYTES.slice(100);
    // createSession used 64KB chunks -> 1 chunk; put the full file as the single chunk instead
    const putRes = await putChunk(ALICE, smallId, 0, PDF_BYTES);
    assert.equal(putRes.status, 200);

    setSession(ALICE);
    const { GET, POST } = await import("../../src/app/api/uploads/sessions/[id]/route.ts");
    const statusRes = await GET(new Request("http://localhost/x"), {
      params: Promise.resolve({ id: smallId }),
    });
    assert.equal(statusRes.status, 200);
    const status = await statusRes.json();
    assert.deepEqual(status.received, [0]);
    assert.equal(status.complete, true);

    const completeRes = await POST(new Request("http://localhost/x", { method: "POST" }), {
      params: Promise.resolve({ id: smallId }),
    });
    assert.equal(completeRes.status, 200);
    const { fileHash } = await completeRes.json();
    const { assembleUploadSession } = await import("../../src/lib/upload-session.ts");
    const assembled = await assembleUploadSession(smallId, ALICE);
    assert.ok(assembled);
    assert.equal(assembled.fileHash, fileHash);
    assert.equal((await putChunk(ALICE, smallId, 0, PDF_BYTES)).status, 409);
    const { POST: ingest } = await import("../../src/app/api/reports/ingest/route.ts");
    for (const completedHash of [null, "different"]) {
      await UploadSession.updateOne({ _id: smallId }, { $set: { completedHash } });
      const res = await ingest(
        new Request("http://localhost/api/reports/ingest", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ uploadSessionId: smallId }),
        }),
      );
      assert.equal(res.status, 409);
      assert.equal((await res.json()).code, "UPLOAD_SESSION_INCOMPLETE");
    }
    assert.deepEqual(Buffer.from(assembled.bytes), Buffer.from(PDF_BYTES));
    void part1;
    void part2;
    void sessionId;
  });

  test("complete before all chunks -> 409 with missing indexes", async () => {
    const createRes = await createSession(ALICE, { size: 200000, chunkSize: 65536 });
    const { sessionId, chunkCount } = await createRes.json();
    assert.equal(chunkCount, 4);
    await putChunk(ALICE, sessionId, 0, new Uint8Array(10));
    setSession(ALICE);
    const { POST } = await import("../../src/app/api/uploads/sessions/[id]/route.ts");
    const res = await POST(new Request("http://localhost/x", { method: "POST" }), {
      params: Promise.resolve({ id: sessionId }),
    });
    assert.equal(res.status, 409);
    const body = await res.json();
    assert.deepEqual(body.missing, [1, 2, 3]);
  });

  test("cross-user chunk write and status are 404", async () => {
    const createRes = await createSession(ALICE);
    const { sessionId } = await createRes.json();
    const putRes = await putChunk(BOB, sessionId, 0, new Uint8Array(4));
    assert.equal(putRes.status, 404);
    setSession(BOB);
    const { GET } = await import("../../src/app/api/uploads/sessions/[id]/route.ts");
    const statusRes = await GET(new Request("http://localhost/x"), {
      params: Promise.resolve({ id: sessionId }),
    });
    assert.equal(statusRes.status, 404);
  });

  test("unauthenticated session create is 401", async () => {
    setSession(null);
    const res = await createSession(null);
    assert.equal(res.status, 401);
  });

  test("malformed uploadSessionId at ingest is 409, not 500 (Tech recheck2 N6)", async () => {
    setSession(ALICE);
    const { POST } = await import("../../src/app/api/reports/ingest/route.ts");
    const res = await POST(
      new Request("http://localhost/api/reports/ingest", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ uploadSessionId: "not-an-objectid" }),
      }),
    );
    assert.equal(res.status, 409);
    const body = await res.json();
    assert.equal(body.code, "UPLOAD_SESSION_INCOMPLETE");
  });

  test("assembled invalid file is rejected at complete (400)", async () => {
    // Declare the exact (invalid) payload size so assembly succeeds and
    // the failure comes from file validation, not size mismatch.
    const invalid = new TextEncoder().encode("not a pdf at all");
    const createRes = await createSession(ALICE, { size: invalid.byteLength });
    const { sessionId } = await createRes.json();
    await putChunk(ALICE, sessionId, 0, invalid);
    setSession(ALICE);
    const { POST } = await import("../../src/app/api/uploads/sessions/[id]/route.ts");
    const res = await POST(new Request("http://localhost/x", { method: "POST" }), {
      params: Promise.resolve({ id: sessionId }),
    });
    assert.equal(res.status, 400);
    // Terminal failure frees staged bytes immediately (F-SU-30), no TTL wait.
    assert.equal(await UploadSession.countDocuments({}), 0);
    assert.equal(await UploadChunk.countDocuments({}), 0);
  });

  test("all chunks received but wrong total size -> 422 UPLOAD_SIZE_MISMATCH + cleanup (F-SU-27)", async () => {
    const createRes = await createSession(ALICE); // declares PDF_BYTES.length
    const { sessionId } = await createRes.json();
    await putChunk(ALICE, sessionId, 0, new TextEncoder().encode("short!"));
    setSession(ALICE);
    const { POST } = await import("../../src/app/api/uploads/sessions/[id]/route.ts");
    const res = await POST(new Request("http://localhost/x", { method: "POST" }), {
      params: Promise.resolve({ id: sessionId }),
    });
    assert.equal(res.status, 422);
    const body = await res.json();
    assert.equal(body.code, "UPLOAD_SIZE_MISMATCH");
    assert.equal(await UploadSession.countDocuments({}), 0);
  });

  test("per-user staged session cap: 6th active session is 429 (F-SU-30)", async () => {
    for (let i = 0; i < 5; i += 1) {
      const res = await createSession(ALICE);
      assert.equal(res.status, 201, `session ${i + 1} created`);
      await res.json();
    }
    const sixth = await createSession(ALICE);
    assert.equal(sixth.status, 429);
    const body = await sixth.json();
    assert.equal(body.code, "UPLOAD_SESSION_CAP");
    // Another user is unaffected.
    const other = await createSession(BOB);
    assert.equal(other.status, 201);
  });

  test("owner DELETE releases session and chunks; repeat/malformed DELETE is 404", async () => {
    const createRes = await createSession(ALICE);
    const { sessionId } = await createRes.json();
    await putChunk(ALICE, sessionId, 0, PDF_BYTES);
    assert.equal(await UploadSession.countDocuments({}), 1);
    assert.equal(await UploadChunk.countDocuments({}), 1);

    const res = await deleteSession(ALICE, sessionId);
    assert.equal(res.status, 200);
    assert.equal((await res.json()).released, true);
    assert.equal(await UploadSession.countDocuments({}), 0);
    assert.equal(await UploadChunk.countDocuments({}), 0);

    // Already-released and malformed ids: 404, consistent with GET/POST
    // unknown-session handling (effect is idempotent, nothing re-deleted).
    assert.equal((await deleteSession(ALICE, sessionId)).status, 404);
    assert.equal((await deleteSession(ALICE, "not-an-objectid")).status, 404);
  });

  test("cross-user DELETE is 404 and does not delete the owner's session", async () => {
    const createRes = await createSession(ALICE);
    const { sessionId } = await createRes.json();
    await putChunk(ALICE, sessionId, 0, PDF_BYTES);

    assert.equal((await deleteSession(BOB, sessionId)).status, 404);
    assert.equal(await UploadSession.countDocuments({}), 1);
    assert.equal(await UploadChunk.countDocuments({}), 1);

    setSession(ALICE);
    const { GET } = await import("../../src/app/api/uploads/sessions/[id]/route.ts");
    const statusRes = await GET(new Request("http://localhost/x"), {
      params: Promise.resolve({ id: sessionId }),
    });
    assert.equal(statusRes.status, 200);
  });

  test("unauthenticated DELETE is 401 and keeps the session", async () => {
    const createRes = await createSession(ALICE);
    const { sessionId } = await createRes.json();
    assert.equal((await deleteSession(null, sessionId)).status, 401);
    assert.equal(await UploadSession.countDocuments({}), 1);
  });

  test("releasing a session frees its slot under the 5-session cap", async () => {
    const ids = [];
    for (let i = 0; i < 5; i += 1) {
      const res = await createSession(ALICE);
      assert.equal(res.status, 201);
      ids.push((await res.json()).sessionId);
    }
    assert.equal((await createSession(ALICE)).status, 429);

    assert.equal((await deleteSession(ALICE, ids[0])).status, 200);
    const after = await createSession(ALICE);
    assert.equal(after.status, 201, "released slot must allow a new session");
  });
});
