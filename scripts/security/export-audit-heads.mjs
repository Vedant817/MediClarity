// T2.14 -- export the chain heads for WORM storage.
//
//   node --experimental-strip-types scripts/security/export-audit-heads.mjs [--out heads.json]
//
// Writes one line per scope with its latest seq and hash. Uploading the file to
// S3 Object Lock (compliance mode) is an ops step needing real credentials and
// a bucket policy; see docs/security/AUDIT_LOG.md.
import { writeFileSync } from "node:fs";
import mongoose from "mongoose";
import connectDB from "../../src/lib/db.ts";
import { loadDotEnvIntoProcess } from "../../src/lib/dotenv.ts";
import AuditLog from "../../src/models/auditLog.ts";

loadDotEnvIntoProcess();
await connectDB();

const scopes = await AuditLog.distinct("scope", { seq: { $exists: true } });
const heads = [];
for (const scope of scopes.sort()) {
  const head = await AuditLog.findOne({ scope, seq: { $exists: true } })
    .sort({ seq: -1 })
    .select({ scope: 1, seq: 1, hash: 1, createdAt: 1 })
    .lean();
  if (head) {
    heads.push({
      scope: head.scope,
      seq: head.seq,
      hash: head.hash,
      eventCreatedAt: new Date(head.createdAt).toISOString(),
    });
  }
}

const document = { exportedAt: new Date().toISOString(), heads };
const outIndex = process.argv.indexOf("--out");
const out = outIndex >= 0 ? process.argv[outIndex + 1] : null;
const text = `${JSON.stringify(document, null, 2)}\n`;
if (out) writeFileSync(out, text);
else process.stdout.write(text);

await mongoose.disconnect();
