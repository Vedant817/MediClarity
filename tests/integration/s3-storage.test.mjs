// The S3-compatible storage provider against a local S3 server: bytes
// round-trip through a signed URL, and destroy removes the object.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import S3rver from "s3rver";
import { jsPDF } from "jspdf";

const PORT = 9301;
let server;
let storage;

before(async () => {
  server = new S3rver({
    port: PORT,
    address: "127.0.0.1",
    silent: true,
    directory: ".local-fixtures/s3-integration",
    configureBuckets: [{ name: "mediclarity-test" }],
    allowMismatchedSignatures: true,
  });
  await server.run();
  process.env.STORAGE_PROVIDER = "s3";
  process.env.S3_ENDPOINT = `http://127.0.0.1:${PORT}`;
  process.env.S3_BUCKET = "mediclarity-test";
  process.env.S3_ACCESS_KEY_ID = "S3RVER";
  process.env.S3_SECRET_ACCESS_KEY = "S3RVER";
  process.env.S3_REGION = "us-east-1";
  ({ storage } = await import("../../src/lib/storage.ts"));
});

after(async () => {
  await server?.close();
});

test("the S3 provider round-trips bytes and destroys them", async () => {
  const pdf = new jsPDF({ unit: "pt", format: "a4" });
  pdf.text("S3 provider integration", 40, 60);
  const bytes = Buffer.from(pdf.output("arraybuffer"));
  const dataUri = `data:application/pdf;base64,${bytes.toString("base64")}`;

  const stored = await storage.upload(dataUri, { folder: "reports" });
  assert.equal(stored.bytes, bytes.length);
  assert.match(stored.public_id, /^reports\//);

  const response = await fetch(stored.secure_url);
  assert.equal(response.ok, true);
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes);

  await storage.destroy(stored.public_id);
  const gone = await fetch(stored.secure_url);
  assert.equal(gone.ok, false, "the object is gone after destroy");
});

test("the query-string contract minio relies on works on the overridden tree", async () => {
  // F-SU-04 (real-user QA on 48a904d): decode-uri-component@0.5.1, the
  // security override, is ESM-only, so query-string@7's CJS parse throws
  // ("decodeComponent is not a function"). Pinned minio@8.0.7 only calls
  // qs.stringify - pin that contract through minio's own resolution so a
  // minio bump that starts parsing query strings fails here, loudly.
  const { createRequire } = await import("node:module");
  const fromTest = createRequire(import.meta.url);
  const minioRequire = createRequire(fromTest.resolve("minio"));
  const qs = minioRequire("query-string");
  assert.equal(qs.stringify({ a: "x y", b: "1+2" }), "a=x%20y&b=1%2B2");
});

test("the provider is Cloudinary unless S3 is selected", async () => {
  const { storageProvider } = await import("../../src/lib/storage.ts");
  assert.equal(storageProvider().name, "s3");
  process.env.STORAGE_PROVIDER = "cloudinary";
  assert.equal(storageProvider().name, "cloudinary");
  process.env.STORAGE_PROVIDER = "s3";
});
