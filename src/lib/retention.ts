// DPDP retention purge (Goal 6/7): deletes reports past the user's own
// configured retention window (UserPreference.reportRetentionMonths, by
// report date). Storage objects are destroyed best-effort (failures are
// counted and logged, never silently ignored); DB rows are removed for
// the report and everything scoped to it. Every purge writes an audit
// event in the owner's chain. Bounded per run for cron safety.
import connectDB from "./db.ts";
import Report from "@/models/report";
import LabResult from "@/models/labResult";
import LabCorrection from "@/models/labCorrection";
import Medication from "@/models/medication";
import EducationCard from "@/models/educationCard";
import VaultShare from "@/models/vaultShare";
import LlmUsageRecord from "@/models/llmUsage";
import UserPreference from "@/models/userPreference";
import UploadSession from "@/models/uploadSession";
import { discardS3SessionChunks } from "./upload-session.ts";
import { storage } from "./storage.ts";
import { appendAuditEvent } from "./audit-log.ts";
import { logger } from "./logger.ts";

/**
 * Best-effort storage reference from a legacy stored fileUrl (rows written
 * before storageId persistence). Cloudinary: /image|raw/upload/v<n>/<id>.<ext>.
 * S3 path-style presigned URLs: /<bucket>/<key>.
 */
export function parseStorageRef(
  fileUrl: string,
): { publicId: string; resourceType?: string } | null {
  try {
    const url = new URL(fileUrl);
    const parts = url.pathname.split("/").filter(Boolean);
    const uploadIdx = parts.indexOf("upload");
    if (uploadIdx >= 0) {
      const resourceType = parts[uploadIdx - 1];
      let rest = parts.slice(uploadIdx + 1);
      if (/^v\d+$/.test(rest[0] ?? "")) rest = rest.slice(1);
      const joined = rest.join("/").replace(/\.[a-zA-Z0-9]+$/, "");
      return joined ? { publicId: joined, resourceType } : null;
    }
    // Path-style S3: first segment is the bucket, the rest is the key.
    if (parts.length >= 2) {
      return { publicId: parts.slice(1).join("/") };
    }
    return null;
  } catch {
    return null;
  }
}

export function subtractMonths(date: Date, months: number): Date {
  const d = new Date(date);
  d.setMonth(d.getMonth() - months);
  return d;
}

/**
 * D02: the single expired-report definition shared by the purge sweep
 * and the user-facing preview, so the preview can never disagree
 * with what the sweep will delete. A report expires when its printed
 * report date is older than the cutoff; reports without a printed
 * date fall back to their upload instant (basis disclosed in preview).
 */
export function expiredReportsFilter(userId: string, cutoff: Date) {
  return {
    userId,
    $or: [{ reportDate: { $lt: cutoff } }, { reportDate: null, createdAt: { $lt: cutoff } }],
  };
}

let purgeChain: Promise<unknown> = Promise.resolve();

export async function purgeExpiredReports(
  options: {
    now?: Date;
    batchLimit?: number;
  } = {},
): Promise<{ users: number; reportsDeleted: number; storageFailures: number }> {
  // Serialize concurrent sweeps in this instance (SysDesign m-6):
  // overlapping cron calls would double-delete and double-audit.
  // (Multi-instance deployments still race; the sweep is idempotent.)
  const run = purgeChain.then(
    () => purgeExpiredReportsInner(options),
    () => purgeExpiredReportsInner(options),
  );
  purgeChain = run.catch(() => {});
  return run;
}

async function purgeExpiredReportsInner(
  options: {
    now?: Date;
    batchLimit?: number;
  } = {},
): Promise<{ users: number; reportsDeleted: number; storageFailures: number }> {
  await connectDB();
  const now = options.now ?? new Date();
  const limit = options.batchLimit ?? 500;
  const prefs = await UserPreference.find({
    reportRetentionMonths: { $ne: null, $exists: true },
  })
    .select({ userId: 1, reportRetentionMonths: 1 })
    .lean();

  let reportsDeleted = 0;
  let storageFailures = 0;
  for (const pref of prefs) {
    if (reportsDeleted >= limit) break;
    const months = pref.reportRetentionMonths;
    if (!months || months < 1) continue;
    const cutoff = subtractMonths(now, months);
    const expired = await Report.find(expiredReportsFilter(pref.userId, cutoff))
      .select({ _id: 1, fileUrl: 1, storageId: 1, storageResourceType: 1, deletedAt: 1 })
      .limit(limit - reportsDeleted)
      .lean();
    for (const report of expired) {
      // D02 fence: reads treat the report as gone from here on, even
      // if storage destruction fails and the sweep retries next run.
      if (!report.deletedAt) {
        await Report.updateOne({ _id: report._id }, { $set: { deletedAt: new Date(now) } }).catch(
          () => undefined,
        );
      }
      const ref = report.storageId
        ? { publicId: report.storageId, resourceType: report.storageResourceType }
        : report.fileUrl
          ? parseStorageRef(report.fileUrl)
          : null;
      if (ref) {
        try {
          const outcome = await storage.destroy(
            ref.publicId,
            ref.resourceType ? { resource_type: ref.resourceType } : undefined,
          );
          if (outcome.result && outcome.result !== "ok" && outcome.result !== "not found") {
            storageFailures += 1;
            logger.warn(
              { reportId: String(report._id), outcome: outcome.result },
              "retention purge: storage destroy unconfirmed; report kept for next sweep",
            );
            continue;
          }
        } catch (err) {
          storageFailures += 1;
          logger.warn(
            { errName: err instanceof Error ? err.name : "unknown", reportId: String(report._id) },
            "retention purge: storage destroy failed (report kept for next sweep)",
          );
          continue;
        }
      }
      const cascade = await Promise.allSettled([
        LabResult.deleteMany({ reportId: report._id, userId: pref.userId }),
        LabCorrection.deleteMany({ reportId: report._id, userId: pref.userId }),
        Medication.deleteMany({ reportId: report._id, userId: pref.userId }),
        EducationCard.deleteMany({ reportId: report._id, userId: pref.userId }),
        VaultShare.deleteMany({ reportId: report._id }),
        LlmUsageRecord.deleteMany({ reportId: String(report._id) }),
      ]);
      if (cascade.some((r) => r.status === "rejected")) {
        // Keep the report for the next sweep instead of orphaning rows
        // behind a deleted report shell (Tech delta cascade minor).
        logger.error(
          { reportId: String(report._id), userId: pref.userId },
          "retention purge: cascade delete failed; report kept for retry",
        );
        continue;
      }
      await Report.deleteOne({ _id: report._id, userId: pref.userId });
      await appendAuditEvent({
        scope: pref.userId,
        action: "retention_purge",
        actorId: pref.userId,
        resourceType: "report",
        resourceId: String(report._id),
        metadata: { retentionMonths: months },
      }).catch(() => {});
      reportsDeleted += 1;
    }
  }
  return { users: prefs.length, reportsDeleted, storageFailures };
}

/**
 * Expired S3-staged upload sessions: Mongo's TTL removes the session doc
 * but cannot delete S3 chunk objects, and once the doc is gone its keys
 * are undiscoverable. Sweep expired s3 sessions here: delete the chunk
 * objects FIRST (failures keep the session for the next sweep), then the
 * doc. Mongo-backed sessions need no sweep (UploadChunk TTL owns bytes).
 */
export async function purgeExpiredUploadSessions(
  options: {
    now?: Date;
    batchLimit?: number;
  } = {},
): Promise<{ uploadSessionsDeleted: number; uploadStorageFailures: number }> {
  await connectDB();
  const now = options.now ?? new Date();
  const limit = options.batchLimit ?? 500;
  const expired = await UploadSession.find({
    storageBackend: "s3",
    expiresAt: { $lt: now },
  })
    .select({ _id: 1, chunkCount: 1, storageBackend: 1 })
    .limit(limit)
    .lean();

  let uploadSessionsDeleted = 0;
  let uploadStorageFailures = 0;
  for (const session of expired) {
    try {
      await discardS3SessionChunks(session);
    } catch (err) {
      uploadStorageFailures += 1;
      logger.warn(
        { errName: err instanceof Error ? err.name : "unknown", sessionId: String(session._id) },
        "retention purge: expired S3 session chunk cleanup failed (session kept for next sweep)",
      );
      continue;
    }
    await UploadSession.deleteOne({ _id: session._id });
    uploadSessionsDeleted += 1;
  }
  return { uploadSessionsDeleted, uploadStorageFailures };
}
