/**
 * P6 T2.12 — Migrate any legacy raw `token` fields on `vaultshares` to `tokenHash = sha256(token)`.
 *
 * Usage:
 *   node --experimental-strip-types scripts/migrations/20261226-hash-share-tokens.ts [--apply] [--allow-non-local]
 *
 * Safety rails:
 * - Dry-run by default; requires `--apply` to mutate the database.
 * - Idempotent: running again finds zero documents with `token` remaining.
 * - Never logs raw token values.
 */
import { createHash } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import mongoose from "mongoose";
import connectDB from "../../src/lib/db.ts";
import { loadDotEnvIntoProcess } from "../../src/lib/dotenv.ts";
import { serverEnv } from "../../src/lib/env.ts";

export type LegacyShareDoc = {
  _id: unknown;
  token?: unknown;
  tokenHash?: unknown;
};

export type ShareTokenMigrationPlan = {
  needsUpdate: boolean;
  setTokenHash?: string;
  unsetToken: boolean;
  skippedReason?: string;
};

export type ShareCollectionLike = {
  find: (
    filter: Record<string, unknown>,
  ) => AsyncIterable<LegacyShareDoc> | Promise<LegacyShareDoc[]>;
  updateOne: (filter: Record<string, unknown>, update: Record<string, unknown>) => Promise<unknown>;
};

export type MigrationReport = {
  mode: "dry-run" | "apply";
  scanned: number;
  needsUpdate: number;
  hashedMissing: number;
  unsetOnly: number;
  skipped: number;
  applied: number;
};

export function hashLegacyShareToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/**
 * Pure migration planner for a single raw `vaultshares` document.
 * Computes `tokenHash` if missing and plans `$unset: { token: "" }`.
 */
export function planShareTokenMigration(doc: LegacyShareDoc): ShareTokenMigrationPlan {
  if (!Object.hasOwn(doc, "token")) {
    return { needsUpdate: false, unsetToken: false };
  }

  const hasValidHash = typeof doc.tokenHash === "string" && doc.tokenHash.length > 0;
  if (typeof doc.token === "string" && doc.token.length > 0) {
    if (hasValidHash) {
      return { needsUpdate: true, unsetToken: true };
    }
    return {
      needsUpdate: true,
      setTokenHash: hashLegacyShareToken(doc.token),
      unsetToken: true,
    };
  }

  if (hasValidHash) {
    return { needsUpdate: true, unsetToken: true };
  }

  return {
    needsUpdate: false,
    unsetToken: false,
    skippedReason: "legacy token is empty or non-string without tokenHash",
  };
}

/**
 * Scan `vaultshares` directly via the driver collection for any document still carrying `token`.
 */
export async function migrateLegacyShareTokens(
  collection: ShareCollectionLike,
  options: { apply?: boolean } = {},
): Promise<MigrationReport> {
  const apply = Boolean(options.apply);
  const report: MigrationReport = {
    mode: apply ? "apply" : "dry-run",
    scanned: 0,
    needsUpdate: 0,
    hashedMissing: 0,
    unsetOnly: 0,
    skipped: 0,
    applied: 0,
  };

  const cursorOrRows = await collection.find({ token: { $exists: true } });
  for await (const doc of cursorOrRows) {
    report.scanned += 1;
    const plan = planShareTokenMigration(doc);
    if (!plan.needsUpdate) {
      if (plan.skippedReason) report.skipped += 1;
      continue;
    }

    report.needsUpdate += 1;
    if (plan.setTokenHash) report.hashedMissing += 1;
    else report.unsetOnly += 1;

    if (apply) {
      const update: Record<string, unknown> = { $unset: { token: "" } };
      if (plan.setTokenHash) {
        update.$set = { tokenHash: plan.setTokenHash };
      }
      await collection.updateOne({ _id: doc._id }, update);
      report.applied += 1;
    }
  }

  return report;
}

function parseArgs(argv: string[]) {
  let apply = false;
  let allowNonLocal = false;
  for (const arg of argv) {
    if (arg === "--apply") apply = true;
    else if (arg === "--allow-non-local") allowNonLocal = true;
    else throw new Error(`Unknown flag: ${arg}`);
  }
  return { apply, allowNonLocal };
}

function isLocalUri(uri: string) {
  return uri.includes("127.0.0.1") || uri.includes("localhost") || uri.includes("[::1]");
}

async function main() {
  const flags = parseArgs(process.argv.slice(2));
  loadDotEnvIntoProcess(join(dirname(fileURLToPath(import.meta.url)), "..", "..", ".env"));

  const uri = serverEnv.MONGO_URI;
  if (!uri) throw new Error("MONGO_URI is not set; refusing to guess a database");
  if (!isLocalUri(uri) && !flags.allowNonLocal) {
    throw new Error("Non-localhost database requires --allow-non-local");
  }

  await connectDB();
  const db = mongoose.connection.db;
  if (!db) throw new Error("MongoDB connection has no active database handle");

  const collection = db.collection<LegacyShareDoc>("vaultshares");
  const report = await migrateLegacyShareTokens(collection, { apply: flags.apply });
  console.log(JSON.stringify(report, null, 2));
  await mongoose.connection.close();
}

const isCliEntry =
  typeof process.argv[1] === "string" &&
  pathToFileURL(resolve(process.argv[1])).href === import.meta.url;

if (isCliEntry) {
  main().catch(async (error) => {
    console.error(error instanceof Error ? error.message : error);
    try {
      await mongoose.connection.close();
    } catch {
      // connection was never opened
    }
    process.exitCode = 1;
  });
}
