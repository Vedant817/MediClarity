import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { uploadViaChunks } from "../src/lib/resumable-upload.ts";

const file = (last) =>
  new File([new Uint8Array(65536), last], "synthetic.png", { type: "image/png" });
const ok = (body) => Response.json(body);
const status = (code) => new Response(null, { status: code });
function setup(t, put, finish, del) {
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const values = new Map();
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (k) => values.get(k),
      setItem: (k, v) => values.set(k, v),
      removeItem: (k) => values.delete(k),
    },
  });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, "localStorage", original);
    else delete globalThis.localStorage;
  });
  const sessions = new Map();
  const writes = [];
  const deletes = [];
  let seq = 0;
  t.mock.method(globalThis, "fetch", async (url, opts) => {
    if (url === "/api/uploads/sessions") {
      const sessionId = String(++seq).padStart(24, "0");
      const info = { sessionId, chunkCount: 2, chunkSize: 65536, received: [] };
      sessions.set(sessionId, { info, chunks: [] });
      return ok(info);
    }
    const [, id, index] = url.match(/sessions\/([0-9a-f]{24})(?:\/chunks\/(\d+))?$/);
    if (opts?.method === "DELETE") {
      // Record whether the local resume pointer still existed at release
      // time, so tests can assert release happens before the key clears.
      deletes.push({ id, keyPresent: [...values.values()].includes(id) });
      const failure = del?.(id);
      if (failure) return failure;
      sessions.delete(id);
      return ok({ released: true });
    }
    const { info, chunks } = sessions.get(id);
    if (opts.method === "PUT") {
      writes.push([id, Number(index)]);
      const failure = put?.(writes.length);
      if (failure) return failure;
      chunks[index] = Buffer.from(await opts.body.arrayBuffer());
      info.received.push(Number(index));
      return ok(info);
    }
    if (opts.method !== "POST") return ok(info);
    const data = Buffer.concat(chunks);
    return (
      finish?.() ??
      ok({ fileHash: createHash("sha256").update(data).digest("hex"), size: data.length })
    );
  });
  return { values, writes, sessions, deletes };
}

test("one transient retry resends only the failed part", async (t) => {
  const { writes, values } = setup(t, (n) => (n === 2 ? status(503) : null));
  const progress = [];
  await uploadViaChunks(file("a"), (p) => progress.push(p));
  assert.deepEqual(
    writes.map((w) => w[1]),
    [0, 1, 1],
  );
  assert.deepEqual(progress, [50, 100]);
  assert.equal(values.size, 1);
  const retry = await uploadViaChunks(file("a"), () => {});
  assert.equal(writes.length, 3, "lost ingest response must not resend completed chunks");
  retry.acknowledge();
  assert.equal(values.size, 0);
});
test("an interrupted transfer resumes confirmed parts without a full resend", async (t) => {
  const { writes, values } = setup(t, (n) => {
    if (n === 2 || n === 3) throw new TypeError("offline");
  });
  await assert.rejects(
    uploadViaChunks(file("a"), () => {}),
    /interrupted/,
  );
  assert.equal(writes.length, 3);
  assert.match([...values.keys()][0], /^mediclarity-upload-session:v2:[a-f0-9]{64}$/);
  const progress = [];
  await uploadViaChunks(file("a"), (p) => progress.push(p));
  assert.deepEqual(progress, [50, 100]);
  assert.deepEqual(
    writes.map((w) => w[1]),
    [0, 1, 1, 1],
  );
});
test("same-name, same-size edits never inherit chunks and permanent errors are not retried", async (t) => {
  const { writes, sessions } = setup(t, (n) => (n === 2 ? status(403) : null));
  await assert.rejects(uploadViaChunks(file("a"), () => {}));
  await uploadViaChunks(file("b"), () => {});
  assert.equal(sessions.size, 2);
  assert.notEqual(writes[0][0], writes[2][0]);
  assert.deepEqual(
    writes.map((w) => w[1]),
    [0, 1, 0, 1],
  );
});
test("server content mismatch cannot advance to ingest", async (t) => {
  const { values } = setup(t, null, () => ok({ fileHash: "wrong", size: 65537 }));
  await assert.rejects(
    uploadViaChunks(file("a"), () => {}),
    /did not match/,
  );
  assert.equal(values.size, 0);
});
test("explicit cancel releases the server session, then clears the stored resume key", async (t) => {
  const { writes, values, sessions, deletes } = setup(t);
  const controller = new AbortController();
  await assert.rejects(
    uploadViaChunks(
      file("a"),
      (p) => {
        if (p === 50) controller.abort();
      },
      controller.signal,
    ),
    (error) => error instanceof Error && error.name === "AbortError",
  );
  assert.equal(writes.length, 1);
  assert.equal(deletes.length, 1, "cancel must release the server session");
  assert.equal(deletes[0].id, writes[0][0]);
  assert.equal(deletes[0].keyPresent, true, "release must happen before the local key clears");
  assert.equal(values.size, 0, "cancel must clear the stored resume key");
  assert.equal(sessions.size, 0, "cancelled server session must be released, not left to expiry");
  await uploadViaChunks(file("a"), () => {});
  assert.equal(sessions.size, 1, "re-upload after cancel must create a fresh session");
  assert.notEqual(writes[1][0], writes[0][0]);
  assert.deepEqual(
    writes.map((w) => w[1]),
    [0, 0, 1],
  );
});
test("cancel still clears the local key when server release fails", async (t) => {
  const { writes, values, sessions, deletes } = setup(t, null, null, () => {
    throw new TypeError("offline");
  });
  const controller = new AbortController();
  await assert.rejects(
    uploadViaChunks(
      file("a"),
      (p) => {
        if (p === 50) controller.abort();
      },
      controller.signal,
    ),
    (error) => error instanceof Error && error.name === "AbortError",
  );
  assert.equal(writes.length, 1);
  assert.equal(deletes.length, 1, "release must be attempted");
  assert.equal(deletes[0].keyPresent, true, "release must be attempted before clearing the key");
  assert.equal(values.size, 0, "failed release must not strand the local resume pointer");
  assert.equal(sessions.size, 1, "offline release leaves the server session to expire (24h)");
  await uploadViaChunks(file("a"), () => {});
  assert.equal(sessions.size, 2, "re-upload after failed release starts a fresh session");
});
test("private storage unavailable uses multipart without creating a session", async (t) => {
  const { sessions } = setup(t);
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    get() {
      throw new Error("blocked");
    },
  });
  assert.equal(await uploadViaChunks(file("a"), () => {}), null);
  assert.equal(sessions.size, 0);
});
