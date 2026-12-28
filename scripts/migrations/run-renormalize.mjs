// P4 T4.2 — re-normalization migration CLI.
//
//   node --experimental-strip-types scripts/migrations/run-renormalize.mjs [flags]
//
// Flags:
//   --apply            write the updates (default: dry run, only prints the report)
//   --limit <n>        stop after examining n candidate rows
//   --verbose          print every row diff, not only the first few
//   --allow-non-local  permit a non-localhost database (dev/test servers only)
//
// Safety rails built in:
//   - dry run by default; every write needs an explicit --apply
//   - refuses NODE_ENV=production: re-normalizing real patient data is a
//     human-arranged maintenance run, not an agent session with a flag
//   - refuses a non-localhost database unless --allow-non-local
//   - replays only from the stored `original` row; rows without one are
//     reported as not replayable and left untouched
//   - the report redacts credentials from the connection string
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import mongoose from "mongoose";
import connectDB from "../../src/lib/db.ts";
import { loadDotEnvIntoProcess } from "../../src/lib/dotenv.ts";
import { serverEnv } from "../../src/lib/env.ts";
import LabResult from "../../src/models/labResult.ts";
import {
  buildRenormalizationUpdate,
  CURRENT_NORMALIZATION_VERSION,
  needsRenormalization,
  RENORMALIZED_FIELDS,
} from "./renormalize.mjs";

const MAX_EXAMPLES = 10;

function parseArgs(argv) {
  const flags = { apply: false, verbose: false, allowNonLocal: false, limit: 0 };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--apply") flags.apply = true;
    else if (arg === "--verbose") flags.verbose = true;
    else if (arg === "--allow-non-local") flags.allowNonLocal = true;
    else if (arg === "--limit") {
      flags.limit = Number.parseInt(argv[index + 1] ?? "", 10);
      index += 1;
      if (!Number.isFinite(flags.limit) || flags.limit <= 0) {
        throw new Error("--limit needs a positive integer");
      }
    } else {
      throw new Error(`Unknown flag: ${arg}`);
    }
  }
  return flags;
}

function redact(uri) {
  return uri.replace(/\/\/[^@/]+@/, "//***@");
}

function isLocalUri(uri) {
  return uri.includes("127.0.0.1") || uri.includes("localhost") || uri.includes("[::1]");
}

function sameValue(before, after) {
  if (before === after) return true;
  if (typeof before !== typeof after) return false;
  if (before && after && typeof before === "object") {
    return JSON.stringify(before) === JSON.stringify(after);
  }
  return false;
}

function describeChanges(doc, update) {
  const changes = [];
  for (const field of RENORMALIZED_FIELDS) {
    if (field in update.unset) {
      const before = doc[field];
      if (before !== undefined && before !== null) changes.push(`${field}: ${before} -> (removed)`);
      continue;
    }
    const before = doc[field];
    const after = update.set[field];
    if (field === "normalization") {
      const beforeVersion = before?.version;
      if (beforeVersion !== after?.version) {
        changes.push(`normalization.version: ${beforeVersion ?? "(none)"} -> ${after?.version}`);
      }
      continue;
    }
    if (!sameValue(before, after)) changes.push(`${field}: ${before ?? "(none)"} -> ${after}`);
  }
  return changes;
}

async function main() {
  const flags = parseArgs(process.argv.slice(2));
  loadDotEnvIntoProcess(join(dirname(fileURLToPath(import.meta.url)), "..", "..", ".env"));

  const uri = serverEnv.MONGO_URI;
  if (!uri) throw new Error("MONGO_URI is not set; refusing to guess a database");
  if (serverEnv.NODE_ENV === "production") {
    throw new Error(
      "refusing to run against production: re-normalizing real patient data is a human-arranged maintenance run",
    );
  }
  if (!isLocalUri(uri) && !flags.allowNonLocal) {
    throw new Error(`non-localhost database requires --allow-non-local (${redact(uri)})`);
  }

  await connectDB();

  const report = {
    database: redact(uri),
    mode: flags.apply ? "apply" : "dry-run",
    current_normalization_version: CURRENT_NORMALIZATION_VERSION,
    candidates: 0,
    replayed: 0,
    not_replayable: 0,
    applied: 0,
    examples: [],
    not_replayable_examples: [],
  };

  const cursor = LabResult.find({
    "normalization.version": { $ne: CURRENT_NORMALIZATION_VERSION },
  }).cursor();

  for await (const doc of cursor) {
    if (!needsRenormalization(doc)) continue;
    report.candidates += 1;

    const update = buildRenormalizationUpdate(doc);
    if (!update) {
      report.not_replayable += 1;
      if (report.not_replayable_examples.length < MAX_EXAMPLES) {
        report.not_replayable_examples.push({
          id: String(doc._id),
          test: typeof doc.original?.test === "string" ? doc.original.test : "(no original)",
          reason: "the stored original row cannot be replayed; left untouched",
        });
      }
    } else {
      report.replayed += 1;
      if (report.examples.length < (flags.verbose ? Number.POSITIVE_INFINITY : MAX_EXAMPLES)) {
        const changes = describeChanges(doc, update);
        if (changes.length > 0) {
          report.examples.push({
            id: String(doc._id),
            test: doc.original?.test,
            changes,
          });
        }
      }
      if (flags.apply) {
        await LabResult.updateOne(
          { _id: doc._id },
          {
            $set: update.set,
            ...(Object.keys(update.unset).length > 0 ? { $unset: update.unset } : {}),
          },
        );
        report.applied += 1;
      }
    }

    if (flags.limit > 0 && report.candidates >= flags.limit) break;
  }

  console.log(JSON.stringify(report, null, 2));
  await mongoose.connection.close();
}

main().catch(async (error) => {
  console.error(error instanceof Error ? error.message : error);
  try {
    await mongoose.connection.close();
  } catch {
    // connection was never opened
  }
  process.exitCode = 1;
});
