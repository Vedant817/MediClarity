// F-SU-30 remainder: S3 chunk staging routing helpers (pure, no I/O).
// Backend routing follows the STORED session field, never the live env,
// so a provider flip cannot strand an in-flight session.
import { test } from "node:test";
import assert from "node:assert/strict";
import { activeChunkBackend, chunkObjectKey, sessionChunkBackend } from "../src/lib/storage.ts";

const ID = "64b64c2f4f1a2b3c4d5e6f70";

test("chunk keys are per-session prefixed part objects", () => {
  assert.equal(chunkObjectKey(ID, 0), `uploads/${ID}/0.part`);
  assert.equal(chunkObjectKey(ID, 17), `uploads/${ID}/17.part`);
  // Mixed-case ids canonicalize to lowercase (Mongo resolves them, S3 keys
  // are case-sensitive — PUT/assembly/cleanup must agree on one spelling).
  assert.equal(chunkObjectKey(ID.toUpperCase(), 3), `uploads/${ID}/3.part`);
});

test("chunk keys reject malformed session ids and indexes", () => {
  assert.throws(() => chunkObjectKey("not-an-objectid", 0));
  assert.throws(() => chunkObjectKey("../escape", 0));
  assert.throws(() => chunkObjectKey(`${ID}/0.part`, 0));
  assert.throws(() => chunkObjectKey(ID, -1));
  assert.throws(() => chunkObjectKey(ID, 1.5));
});

test("stored-field routing: only an explicit s3 record routes to S3", () => {
  assert.equal(sessionChunkBackend({ storageBackend: "s3" }), "s3");
  assert.equal(sessionChunkBackend({ storageBackend: "mongo" }), "mongo");
  // Legacy sessions created before the field existed have no value.
  assert.equal(sessionChunkBackend({}), "mongo");
  assert.equal(sessionChunkBackend({ storageBackend: null }), "mongo");
  assert.equal(sessionChunkBackend(null), "mongo");
  assert.equal(sessionChunkBackend(undefined), "mongo");
  assert.equal(sessionChunkBackend({ storageBackend: "garbage" }), "mongo");
});

test("the active backend for NEW sessions follows STORAGE_PROVIDER", (t) => {
  const original = process.env.STORAGE_PROVIDER;
  t.after(() => {
    if (original === undefined) delete process.env.STORAGE_PROVIDER;
    else process.env.STORAGE_PROVIDER = original;
  });
  process.env.STORAGE_PROVIDER = "s3";
  assert.equal(activeChunkBackend(), "s3");
  process.env.STORAGE_PROVIDER = "cloudinary";
  assert.equal(activeChunkBackend(), "mongo");
  delete process.env.STORAGE_PROVIDER;
  assert.equal(activeChunkBackend(), "mongo");
});
