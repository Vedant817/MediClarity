// T2.4: scans MongoDB collections for unencrypted PHI fields.
// Prints counts only — never logs field values, IDs, or patient data (N5).
import mongoose from "mongoose";
import { loadDotEnvIntoProcess } from "../../src/lib/dotenv.ts";
import { serverEnv } from "../../src/lib/env.ts";
import {
  isCiphertext,
  ENCRYPTED_PHI_FIELDS,
  type PhiFieldSpec,
} from "../../src/server/repositories/encryption-hooks.ts";

export interface PlaintextScanResult {
  readonly collection: string;
  readonly sampled: number;
  readonly plaintextFields: Record<string, number>;
  readonly encryptedFields: Record<string, number>;
  readonly clean: boolean;
}

function getNestedValue(doc: Record<string, unknown>, path: string): unknown {
  const parts = path.split(".");
  let cur: unknown = doc;
  for (const part of parts) {
    if (!cur || typeof cur !== "object" || Array.isArray(cur)) return undefined;
    cur = (cur as Record<string, unknown>)[part];
  }
  return cur;
}

export function scanDocumentsForPlaintext(
  spec: PhiFieldSpec,
  docs: Array<Record<string, unknown>>,
): PlaintextScanResult {
  const plaintextFields: Record<string, number> = {};
  const encryptedFields: Record<string, number> = {};
  for (const field of spec.fields) {
    plaintextFields[field] = 0;
    encryptedFields[field] = 0;
  }
  for (const doc of docs) {
    for (const field of spec.fields) {
      const value = getNestedValue(doc, field);
      if (typeof value !== "string" || value.length === 0) continue;
      if (isCiphertext(value)) encryptedFields[field] += 1;
      else plaintextFields[field] += 1;
    }
  }
  const clean = Object.values(plaintextFields).every((count) => count === 0);
  return {
    collection: spec.collection,
    sampled: docs.length,
    plaintextFields,
    encryptedFields,
    clean,
  };
}

async function main() {
  loadDotEnvIntoProcess(".env");
  const sampleArg = process.argv.find((arg) => arg.startsWith("--sample="));
  const sampleSize = sampleArg
    ? Math.max(1, Math.min(10000, Number(sampleArg.split("=")[1])))
    : 200;
  const mongoUri = serverEnv.MONGO_URI;
  if (!mongoUri) {
    throw new Error("MONGO_URI is required");
  }
  await mongoose.connect(mongoUri);
  try {
    const db = mongoose.connection.db;
    if (!db) throw new Error("Database handle unavailable");
    const results: PlaintextScanResult[] = [];
    for (const spec of ENCRYPTED_PHI_FIELDS) {
      const docs = (await db
        .collection(spec.collection)
        .find({})
        .limit(sampleSize)
        .toArray()) as Array<Record<string, unknown>>;
      results.push(scanDocumentsForPlaintext(spec, docs));
    }
    process.stdout.write(`${JSON.stringify({ sampleSize, results }, null, 2)}\n`);
    if (results.some((r) => !r.clean)) {
      process.exitCode = 1;
    }
  } finally {
    await mongoose.disconnect();
  }
}

if (process.argv[1]?.endsWith("scan-plaintext-phi.ts")) {
  main().catch((err) => {
    process.stderr.write(
      `scan-plaintext-phi failed: ${err instanceof Error ? err.message : "unknown"}\n`,
    );
    process.exit(1);
  });
}
