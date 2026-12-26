// T2.5: idempotent, batched, resumable migration encrypting plaintext PHI fields.
// Default mode is DRY RUN. Pass --apply to mutate documents.
// Stores checkpoint state in `_migration_checkpoints` so an interrupted run resumes
// safely without re-encrypting already-ciphertext values. Never logs PHI (N5).
import mongoose from "mongoose";
import { loadDotEnvIntoProcess } from "../../src/lib/dotenv.ts";
import { serverEnv } from "../../src/lib/env.ts";
import type { EnvelopeCrypto } from "../../src/server/crypto/index.ts";
import {
  ENCRYPTED_PHI_FIELDS,
  encryptPhiString,
  getEnvelopeCrypto,
  isCiphertext,
  type PhiFieldSpec,
} from "../../src/server/repositories/encryption-hooks.ts";

export interface EncryptMigrationOptions {
  readonly apply: boolean;
  readonly batchSize: number;
  readonly migrationId?: string;
}

export interface EncryptMigrationStats {
  readonly collection: string;
  readonly scanned: number;
  readonly encrypted: number;
  readonly alreadyEncrypted: number;
  readonly skippedMissingOwner: number;
}

interface CheckpointDoc {
  _id: string;
  lastId?: string;
  completed?: boolean;
  updatedAt: Date;
}

function getNested(obj: Record<string, unknown>, path: string): unknown {
  const parts = path.split(".");
  let cur: unknown = obj;
  for (const part of parts) {
    if (!cur || typeof cur !== "object" || Array.isArray(cur)) return undefined;
    cur = (cur as Record<string, unknown>)[part];
  }
  return cur;
}

function ownerFieldFor(collection: string): string {
  if (collection === "appointments") return "patientId";
  if (collection === "profiles") return "ownerUserId";
  return "userId";
}

export async function runEncryptMigrationOnDb(
  db: NonNullable<mongoose.Connection["db"]>,
  crypto: EnvelopeCrypto,
  specs: readonly PhiFieldSpec[],
  options: EncryptMigrationOptions,
): Promise<EncryptMigrationStats[]> {
  const migrationId = options.migrationId ?? "20261226-encrypt-phi";
  const checkpoints = db.collection<CheckpointDoc>("_migration_checkpoints");
  const statsList: EncryptMigrationStats[] = [];

  for (const spec of specs) {
    const checkpointKey = `${migrationId}:${spec.collection}`;
    const checkpoint = await checkpoints.findOne({ _id: checkpointKey });
    let lastId = checkpoint?.lastId;
    let scanned = 0;
    let encrypted = 0;
    let alreadyEncrypted = 0;
    let skippedMissingOwner = 0;
    const ownerField = ownerFieldFor(spec.collection);
    const coll = db.collection(spec.collection);

    while (true) {
      const filter: Record<string, unknown> = {};
      if (lastId && mongoose.Types.ObjectId.isValid(lastId)) {
        filter._id = { $gt: new mongoose.Types.ObjectId(lastId) };
      }
      const batch = (await coll
        .find(filter)
        .sort({ _id: 1 })
        .limit(options.batchSize)
        .toArray()) as Array<Record<string, unknown>>;
      if (batch.length === 0) break;

      for (const doc of batch) {
        scanned += 1;
        const docId = String(doc._id);
        const owner = doc[ownerField];
        if (typeof owner !== "string" || !owner) {
          skippedMissingOwner += 1;
          lastId = docId;
          continue;
        }
        const updates: Record<string, string> = {};
        let hadEncrypted = false;
        for (const field of spec.fields) {
          const val = getNested(doc, field);
          if (typeof val !== "string" || val.length === 0) continue;
          if (isCiphertext(val)) {
            hadEncrypted = true;
            continue;
          }
          const ct = await encryptPhiString(crypto, owner, spec.collection, field, docId, val);
          if (typeof ct === "string") {
            updates[field] = ct;
          }
        }
        if (Object.keys(updates).length > 0) {
          encrypted += 1;
          if (options.apply) {
            await coll.updateOne({ _id: doc._id as mongoose.Types.ObjectId }, { $set: updates });
          }
        } else if (hadEncrypted) {
          alreadyEncrypted += 1;
        }
        lastId = docId;
      }

      if (options.apply && lastId) {
        await checkpoints.updateOne(
          { _id: checkpointKey },
          { $set: { lastId, completed: false, updatedAt: new Date() } },
          { upsert: true },
        );
      }
      if (batch.length < options.batchSize) break;
    }

    if (options.apply) {
      await checkpoints.updateOne(
        { _id: checkpointKey },
        { $set: { lastId, completed: true, updatedAt: new Date() } },
        { upsert: true },
      );
    }
    statsList.push({
      collection: spec.collection,
      scanned,
      encrypted,
      alreadyEncrypted,
      skippedMissingOwner,
    });
  }
  return statsList;
}

async function main() {
  loadDotEnvIntoProcess(".env");
  const apply = process.argv.includes("--apply");
  const batchArg = process.argv.find((arg) => arg.startsWith("--batch-size="));
  const batchSize = batchArg ? Math.max(10, Math.min(1000, Number(batchArg.split("=")[1]))) : 200;
  const mongoUri = serverEnv.MONGO_URI;
  if (!mongoUri) throw new Error("MONGO_URI is required");
  if (!serverEnv.KMS_PROVIDER) {
    throw new Error("KMS_PROVIDER must be configured (vault/aws in production, local in dev/test)");
  }
  await mongoose.connect(mongoUri);
  try {
    const db = mongoose.connection.db;
    if (!db) throw new Error("Database handle unavailable");
    const stats = await runEncryptMigrationOnDb(db, getEnvelopeCrypto(), ENCRYPTED_PHI_FIELDS, {
      apply,
      batchSize,
    });
    process.stdout.write(
      `${JSON.stringify({ mode: apply ? "apply" : "dry-run", stats }, null, 2)}\n`,
    );
  } finally {
    await mongoose.disconnect();
  }
}

if (process.argv[1]?.endsWith("20261226-encrypt-phi.ts")) {
  main().catch((err) => {
    process.stderr.write(
      `encrypt-phi migration failed: ${err instanceof Error ? err.message : "unknown"}\n`,
    );
    process.exit(1);
  });
}
