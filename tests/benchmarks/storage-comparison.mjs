// Storage comparison: Cloudinary vs a local S3-compatible store.
//
//   node --experimental-strip-types tests/benchmarks/storage-comparison.mjs
//
// The local side runs s3rver (a test implementation of the S3 API, MIT) to
// measure the floor of an S3-compatible service on this machine: it is not a
// production store (no replication, no durability guarantees). The point is to
// separate storage work from network latency to the vendor.

import { loadDotEnvIntoProcess } from "../../src/lib/dotenv.ts";
loadDotEnvIntoProcess(".env");

import S3rver from "s3rver";
import { jsPDF } from "jspdf";
import { uploader } from "../../src/lib/cloudinary.ts";
import { Client } from "minio";

const pdf = new jsPDF({ unit: "pt", format: "a4" });
pdf.text("Storage comparison document", 40, 60);
const bytes = Buffer.from(pdf.output("arraybuffer"));

const server = new S3rver({
  port: 9200,
  address: "127.0.0.1",
  silent: true,
  directory: ".local-fixtures/s3",
  configureBuckets: [{ name: "lag-inventory" }],
  allowMismatchedSignatures: true,
});
await server.run();

const client = new Client({
  endPoint: "127.0.0.1",
  port: 9200,
  useSSL: false,
  accessKey: "S3RVER",
  secretKey: "S3RVER",
});

async function localS3() {
  await client.putObject("lag-inventory", "report.pdf", bytes, bytes.length, {
    "Content-Type": "application/pdf",
  });
  const stream = await client.getObject("lag-inventory", "report.pdf");
  const chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  const back = Buffer.concat(chunks);
  if (!back.equals(bytes)) throw new Error("bytes differ after round trip");
  return back.length;
}

async function cloudinary() {
  const uploaded = await uploader.upload(
    `data:application/pdf;base64,${bytes.toString("base64")}`,
    {
      folder: "lag-inventory",
    },
  );
  const fetched = await fetch(uploaded.secure_url);
  const back = Buffer.from(await fetched.arrayBuffer());
  if (!back.equals(bytes)) throw new Error("bytes differ after round trip");
  return back.length;
}

async function medianMs(fn, runs = 3) {
  const times = [];
  for (let index = 0; index < runs; index += 1) {
    const start = performance.now();
    await fn();
    times.push(performance.now() - start);
  }
  return Math.round(times.sort((a, b) => a - b)[1]);
}

const localMs = await medianMs(localS3);
const vendorMs = await medianMs(cloudinary);
await server.close();

console.table([
  {
    store: "Cloudinary (vendor)",
    "median ms": vendorMs,
    integrity: "verified",
    decision: "KEEP for production until a self-hosted store is deployed",
  },
  {
    store: "local S3 API (s3rver, test server)",
    "median ms": localMs,
    integrity: "verified",
    decision: "floor only - not a production store",
  },
]);
console.log(
  `network share of the vendor path: ~${Math.max(0, vendorMs - localMs)}ms of ${vendorMs}ms`,
);
