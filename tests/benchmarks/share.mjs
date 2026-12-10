// Sharing benchmark: strict token validation and the narrow share projection
// against their naive alternatives.
//
//   node --import ./tests/integration/register.mjs --experimental-strip-types \
//     tests/benchmarks/share.mjs
//
// Needs a database (in-memory MongoDB), like the integration suite.

import { randomBytes } from "node:crypto";
import { MongoMemoryServer } from "mongodb-memory-server";
import mongoose from "mongoose";

const mongod = await MongoMemoryServer.create();
process.env.MONGO_URI = mongod.getUri("mediclarity_share_bench");

const { isValidShareToken } = await import("../../src/lib/share-token.ts");
const { createShareToken, readPublicShare } = await import("../../src/lib/share.ts");
const { default: connectDB } = await import("../../src/lib/db.ts");
const { default: Report } = await import("../../src/models/report.ts");
const { default: LabResult } = await import("../../src/models/labResult.ts");
const { default: VaultShare } = await import("../../src/models/vaultShare.ts");
await connectDB();

// --- Token validation -------------------------------------------------------
const VALID = 20_000;
const valid = Array.from({ length: VALID }, () => randomBytes(32).toString("base64url"));
const unique = new Set(valid).size;
const junk = Array.from(
  { length: VALID },
  (_, index) =>
    [
      "",
      "abc",
      `${"x".repeat(42)}!`, // wrong character
      `${"A".repeat(42)}+`, // standard-base64 char
      `${"A".repeat(42)}=`,
      `${"A".repeat(43)}A`,
      ` ${"A".repeat(42)}`,
      "🙂".repeat(21),
    ][index % 8],
);
const strictAcceptsJunk = junk.filter((value) => isValidShareToken(value)).length;
const presenceAcceptsJunk = junk.filter(Boolean).length;

// --- Payload exposure -------------------------------------------------------
const owner = "user_share_bench";
const ocrText = "patient details and raw document text ".repeat(10_000); // ~400 KB
const report = await Report.create({
  userId: owner,
  fileUrl: "https://example.invalid/bench.pdf",
  summary: "A summary.",
  ocr: ocrText,
  labResults: [],
});
await LabResult.insertMany(
  Array.from({ length: 200 }, (_, index) => ({
    userId: owner,
    reportId: report._id,
    test: "HbA1c",
    canonicalName: "HbA1c",
    value: 6 + index / 100,
    unit: "%",
    ucumUnit: "%",
    flag: "normal",
    date: new Date("2026-01-05T00:00:00.000Z"),
    source: "ocr",
    original: { test: "HbA1c", value: 6 + index / 100, unit: "%" },
    referenceRangeSource: "not_provided",
    normalization: {
      version: "v",
      aliasMatched: true,
      unitConverted: false,
      loincMapping: "curated_v1",
    },
  })),
);
const { token, tokenHash } = createShareToken();
await VaultShare.create({
  reportId: report._id,
  ownerId: owner,
  tokenHash,
  expiresAt: new Date(Date.now() + 86_400_000),
});
const shared = await readPublicShare(token);
const sharedBytes = Buffer.byteLength(JSON.stringify({ report: shared.report, labs: shared.labs }));
const fullDocs = await Promise.all([
  Report.findById(report._id).lean(),
  LabResult.find({ reportId: report._id }).lean(),
]);
const fullBytes = Buffer.byteLength(JSON.stringify(fullDocs));

console.table([
  {
    check: "token validation",
    generated: VALID,
    collisions: VALID - unique,
    "junk accepted (strict)": strictAcceptsJunk,
    "junk accepted (presence-only)": presenceAcceptsJunk,
    decision: "KEEP strict; DISCARD presence-only",
  },
  {
    check: "share payload",
    generated: "-",
    collisions: "-",
    "junk accepted (strict)": "-",
    "junk accepted (presence-only)": "-",
    decision: `KEEP narrow: ${sharedBytes} bytes shared vs ${fullBytes} full (${(fullBytes / sharedBytes).toFixed(1)}x less exposed)`,
  },
]);

await mongoose.disconnect();
await mongod.stop();
