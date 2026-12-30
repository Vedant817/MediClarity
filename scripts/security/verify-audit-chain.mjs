// T2.14 -- verify the audit hash chain of one scope or of every scope.
//
//   node --experimental-strip-types scripts/security/verify-audit-chain.mjs //     [--scope <id>] [--heads <exported heads.json>]
//
// With --heads, each scope is also checked against the recorded count and head
// hash from the WORM export: a truncated chain tail is valid on its own and is
// only detectable against that external record.
// Exits 1 on the first broken scope, naming the exact seq.
import { readFileSync } from "node:fs";
import mongoose from "mongoose";
import connectDB from "../../src/lib/db.ts";
import { loadDotEnvIntoProcess } from "../../src/lib/dotenv.ts";
import AuditLog from "../../src/models/auditLog.ts";
import { verifyAuditChainForScope } from "../../src/lib/audit-chain.ts";

loadDotEnvIntoProcess();
await connectDB();

const scopeArg = process.argv.includes("--scope")
  ? process.argv[process.argv.indexOf("--scope") + 1]
  : null;
const headsArg = process.argv.includes("--heads")
  ? process.argv[process.argv.indexOf("--heads") + 1]
  : null;
const recorded = headsArg
  ? new Map(
      JSON.parse(readFileSync(headsArg, "utf8")).heads.map((head) => [
        head.scope,
        { count: head.seq, head: head.hash },
      ]),
    )
  : new Map();
const scopes = scopeArg ? [scopeArg] : await AuditLog.distinct("scope", { seq: { $exists: true } });

let failures = 0;
for (const scope of scopes.sort()) {
  const events = await AuditLog.find({ scope, seq: { $exists: true } })
    .sort({ seq: 1 })
    .select({
      scope: 1,
      seq: 1,
      prevHash: 1,
      hash: 1,
      action: 1,
      actorId: 1,
      resourceType: 1,
      resourceId: 1,
      metadata: 1,
      createdAt: 1,
    })
    .lean();
  const result = verifyAuditChainForScope(
    scope,
    events.map((event) => ({ ...event, createdAt: new Date(event.createdAt).toISOString() })),
    recorded.get(scope),
  );
  if (result.ok) {
    console.log(`OK scope=${scope} events=${result.count} head=${result.head.slice(0, 16)}...`);
  } else {
    failures += 1;
    console.error(`FAIL scope=${scope} seq=${result.seq}: ${result.reason}`);
  }
}

await mongoose.disconnect();
process.exit(failures ? 1 : 0);
