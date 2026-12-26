// T2.7 — Migrate legacy public Cloudinary Report assets to authenticated delivery.
//
//   node --experimental-strip-types scripts/migrations/20261226-cloudinary-authenticated.ts [flags]
//
// Flags:
//   --apply            convert assets in Cloudinary and update Report docs (default: dry-run)
//   --batch-size <n>   number of Report documents per MongoDB batch (default: 100)
//   --limit <n>        maximum candidate documents to inspect (default: unlimited)
//   --retry-rejected   re-attempt documents previously marked pending_s3_migration
//   --allow-non-local  permit a non-localhost database URI
//
// Safety properties:
//   - Dry-run by default: zero Cloudinary or MongoDB mutations unless --apply is passed.
//   - Idempotent: confirmed docs have `fileUrl` cleared (`$unset`) and `storageId` set,
//     so subsequent runs find zero legacy public URLs.
//   - Fail-safe fallback: if Cloudinary rejects conversion, marks the report with
//     `storageMigrationStatus: "pending_s3_migration"` (preserving `fileUrl` for T2.8)
//     instead of losing the locator.
//   - Redacted output: prints aggregate counts and redacted DB URI only — never logs
//     filenames, URLs, public IDs, user IDs, or PHI.

import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import mongoose from "mongoose";
import connectDB from "../../src/lib/db.ts";
import { loadDotEnvIntoProcess } from "../../src/lib/dotenv.ts";
import { serverEnv } from "../../src/lib/env.ts";
import {
  ensureConfigured,
  getCloudinarySdk,
  isPublicCloudinaryUrl,
  parseCloudinaryLegacyUrl,
  type CloudinarySdkLike,
} from "../../src/lib/cloudinary.ts";
import Report from "../../src/models/report.ts";

const LEGACY_PUBLIC_CLOUDINARY_REGEX =
  /res(?:-\d+)?\.cloudinary\.com\/[^/]+\/(?:(?:image|raw|video|auto)\/)?upload\//i;

export interface MigrationFlags {
  apply: boolean;
  batchSize: number;
  limit: number;
  retryRejected: boolean;
  allowNonLocal: boolean;
}

export interface MigrationReport {
  mode: "dry-run" | "apply";
  database: string;
  batchSize: number;
  candidates: number;
  wouldConvert: number;
  converted: number;
  markedForS3: number;
  unparseable: number;
  skipped: number;
}

export interface MigrationReportModelLike {
  find: (query: Record<string, unknown>) => {
    sort: (spec: Record<string, 1 | -1>) => {
      limit: (n: number) => {
        select: (proj: Record<string, 0 | 1>) => {
          lean: () => Promise<unknown[]>;
        };
      };
    };
  };
  updateOne: (
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
    options?: Record<string, unknown>,
  ) => Promise<unknown>;
}

export interface MigrationOptions {
  apply?: boolean;
  batchSize?: number;
  limit?: number;
  retryRejected?: boolean;
  sdk?: CloudinarySdkLike;
  reportModel?: MigrationReportModelLike;
  databaseLabel?: string;
}

export function parseMigrationArgs(argv: string[]): MigrationFlags {
  const flags: MigrationFlags = {
    apply: false,
    batchSize: 100,
    limit: 0,
    retryRejected: false,
    allowNonLocal: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--apply") {
      flags.apply = true;
    } else if (arg === "--retry-rejected") {
      flags.retryRejected = true;
    } else if (arg === "--allow-non-local") {
      flags.allowNonLocal = true;
    } else if (arg === "--batch-size") {
      const value = Number.parseInt(argv[index + 1] ?? "", 10);
      index += 1;
      if (!Number.isFinite(value) || value <= 0 || value > 1000) {
        throw new Error("--batch-size requires an integer between 1 and 1000");
      }
      flags.batchSize = value;
    } else if (arg === "--limit") {
      const value = Number.parseInt(argv[index + 1] ?? "", 10);
      index += 1;
      if (!Number.isFinite(value) || value <= 0) {
        throw new Error("--limit requires a positive integer");
      }
      flags.limit = value;
    } else {
      throw new Error(`Unknown flag: ${arg}`);
    }
  }
  return flags;
}

export function redactMongoUri(uri: string): string {
  return uri.replace(/\/\/[^@/]+@/, "//***@");
}

function isLocalUri(uri: string): boolean {
  return uri.includes("127.0.0.1") || uri.includes("localhost") || uri.includes("[::1]");
}

async function convertAssetToAuthenticated(
  sdk: CloudinarySdkLike,
  publicId: string,
  resourceType: string,
): Promise<boolean> {
  try {
    if (typeof sdk.uploader.rename === "function") {
      await sdk.uploader.rename(publicId, publicId, {
        type: "upload",
        to_type: "authenticated",
        resource_type: resourceType,
        invalidate: true,
        overwrite: false,
      });
      return true;
    }
    if (typeof sdk.uploader.explicit === "function") {
      await sdk.uploader.explicit(publicId, {
        type: "authenticated",
        resource_type: resourceType,
        invalidate: true,
      });
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

type CandidateDoc = {
  _id: mongoose.Types.ObjectId;
  fileUrl?: string;
  storageId?: string;
  storageResourceType?: string;
};

export async function migrateCloudinaryAuthenticated(
  options: MigrationOptions = {},
): Promise<MigrationReport> {
  const apply = options.apply ?? false;
  const batchSize = options.batchSize ?? 100;
  const limit = options.limit ?? 0;
  const retryRejected = options.retryRejected ?? false;
  const sdk = options.sdk ?? getCloudinarySdk();
  const reportModel = options.reportModel ?? (Report as unknown as MigrationReportModelLike);

  if (apply && !options.sdk) {
    ensureConfigured();
  }

  const summary: MigrationReport = {
    mode: apply ? "apply" : "dry-run",
    database: options.databaseLabel ?? "connected",
    batchSize,
    candidates: 0,
    wouldConvert: 0,
    converted: 0,
    markedForS3: 0,
    unparseable: 0,
    skipped: 0,
  };

  let lastId: mongoose.Types.ObjectId | null = null;
  let reachedLimit = false;

  while (!reachedLimit) {
    const query: Record<string, unknown> = {
      fileUrl: { $type: "string", $regex: LEGACY_PUBLIC_CLOUDINARY_REGEX },
      ...(retryRejected ? {} : { storageMigrationStatus: { $ne: "pending_s3_migration" } }),
      ...(lastId ? { _id: { $gt: lastId } } : {}),
    };

    const remaining = limit > 0 ? Math.min(batchSize, limit - summary.candidates) : batchSize;
    if (remaining <= 0) break;

    const batch = (await reportModel
      .find(query)
      .sort({ _id: 1 })
      .limit(remaining)
      .select({ _id: 1, fileUrl: 1, storageId: 1, storageResourceType: 1 })
      .lean()) as CandidateDoc[];

    if (batch.length === 0) break;
    lastId = batch[batch.length - 1]._id;

    for (const doc of batch) {
      summary.candidates += 1;

      if (!isPublicCloudinaryUrl(doc.fileUrl)) {
        summary.skipped += 1;
        continue;
      }

      const parsed = parseCloudinaryLegacyUrl(doc.fileUrl);
      const storageId = doc.storageId?.trim() || parsed?.publicId;
      const resourceType =
        (doc.storageResourceType?.trim() && doc.storageResourceType.trim() !== "auto"
          ? doc.storageResourceType.trim()
          : parsed?.resourceType) ?? "image";

      if (!storageId) {
        summary.unparseable += 1;
        continue;
      }

      if (!apply) {
        summary.wouldConvert += 1;
        continue;
      }

      const converted = await convertAssetToAuthenticated(sdk, storageId, resourceType);
      if (converted) {
        await reportModel.updateOne(
          { _id: doc._id },
          {
            $set: {
              storageId,
              storageResourceType: resourceType,
              storageDeliveryType: "authenticated",
            },
            $unset: {
              fileUrl: "",
              storageMigrationStatus: "",
            },
          },
          { strict: false },
        );
        summary.converted += 1;
      } else {
        await reportModel.updateOne(
          { _id: doc._id },
          {
            $set: {
              storageId,
              storageResourceType: resourceType,
              storageMigrationStatus: "pending_s3_migration",
            },
          },
          { strict: false },
        );
        summary.markedForS3 += 1;
      }
    }

    if (limit > 0 && summary.candidates >= limit) {
      reachedLimit = true;
    }
  }

  return summary;
}

async function main(): Promise<void> {
  const flags = parseMigrationArgs(process.argv.slice(2));
  loadDotEnvIntoProcess(join(dirname(fileURLToPath(import.meta.url)), "..", "..", ".env"));

  const uri = serverEnv.MONGO_URI;
  if (!uri) {
    throw new Error("MONGO_URI is not configured");
  }
  if (!isLocalUri(uri) && !flags.allowNonLocal) {
    throw new Error(`Non-localhost database requires --allow-non-local (${redactMongoUri(uri)})`);
  }

  await connectDB();
  const report = await migrateCloudinaryAuthenticated({
    apply: flags.apply,
    batchSize: flags.batchSize,
    limit: flags.limit,
    retryRejected: flags.retryRejected,
    databaseLabel: redactMongoUri(uri),
  });

  console.log(JSON.stringify(report, null, 2));
  await mongoose.connection.close();
}

const isMain =
  Boolean(process.argv[1]) &&
  resolve(fileURLToPath(import.meta.url)).toLowerCase() === resolve(process.argv[1]).toLowerCase();

if (isMain) {
  main().catch(async (error) => {
    // Print error message only; never dump raw objects that could hold URLs/PHI.
    console.error(error instanceof Error ? error.message : "Migration failed");
    try {
      await mongoose.connection.close();
    } catch {
      // connection was not open
    }
    process.exitCode = 1;
  });
}
