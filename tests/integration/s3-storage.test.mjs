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

test("no minio dependency or decode-uri-component override remains (F-SU-04 root fix)", async () => {
  // The S3 provider moved from the minio client to the AWS SDK v3 in Dec
  // 2026: minio@8's query-string@7 CJS parse broke under the
  // decode-uri-component security override, and stream-json advisories
  // rode along. Pin the removal so the override hack cannot creep back.
  const { readFileSync } = await import("node:fs");
  const pkg = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8"));
  assert.equal(pkg.dependencies?.minio, undefined);
  assert.equal(pkg.overrides?.["decode-uri-component"], undefined);
});

test("the provider is Cloudinary unless S3 is selected", async () => {
  const { storageProvider } = await import("../../src/lib/storage.ts");
  assert.equal(storageProvider().name, "s3");
  process.env.STORAGE_PROVIDER = "cloudinary";
  assert.equal(storageProvider().name, "cloudinary");
  process.env.STORAGE_PROVIDER = "s3";
});
