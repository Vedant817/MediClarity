// D01 single-report deletion: fence first (deletedAt + share
// revocation make every read path treat the report as gone), then
// cascade generated records, then destroy the stored object, then
// remove the report doc last. Failures leave the report fenced and
// retryable — a retry resumes cleanup instead of resurrecting it.
// Independently authored records survive: manual medicines and
// user-confirmed OCR medicines (confirmedAt set) are kept.
import { tenantRepos } from "@/server/repositories";
import { storage } from "./storage.ts";
import { parseStorageRef } from "./retention.ts";
import { logger } from "./logger.ts";

export type ReportDeletionPreview = {
  reportId: string;
  labs: number;
  corrections: number;
  activeShares: number;
  educationCards: number;
  pendingMentions: number;
  confirmedMedicinesKept: number;
  visualizations: number;
  hasFile: boolean;
};

type ReportLike = {
  _id: unknown;
  storageId?: string | null;
  storageResourceType?: string | null;
  fileUrl?: string | null;
  visualizations?: unknown[];
  deletedAt?: Date | null;
};

export async function previewReportDeletion(
  userId: string,
  report: ReportLike,
): Promise<ReportDeletionPreview> {
  const reportId = report._id;
  const repos = tenantRepos(userId);
  const [labs, corrections, activeShares, educationCards, pendingMentions, confirmedMedicinesKept] =
    await Promise.all([
      repos.labs.countDocuments({ reportId, userId }),
      repos.labCorrections.countDocuments({ reportId, userId }),
      repos.shares.countDocuments({ reportId, ownerId: userId, revokedAt: null }),
      repos.educationCards.countDocuments({ reportId, userId }),
      repos.medications.countDocuments({ reportId, userId, source: "ocr", status: "pending" }),
      repos.medications.countDocuments({
        reportId,
        userId,
        source: "ocr",
        confirmedAt: { $exists: true, $ne: null },
      }),
    ]);
  return {
    reportId: String(reportId),
    labs,
    corrections,
    activeShares,
    educationCards,
    pendingMentions,
    confirmedMedicinesKept,
    visualizations: Array.isArray(report.visualizations) ? report.visualizations.length : 0,
    hasFile: Boolean(report.storageId || report.fileUrl),
  };
}

export async function fenceAndDeleteReport(
  userId: string,
  report: ReportLike,
): Promise<{ failures: string[] }> {
  const failures: string[] = [];
  const repos = tenantRepos(userId);
  const reportId = report._id;
  const step = async (label: string, run: () => Promise<void>) => {
    try {
      await run();
    } catch (err) {
      failures.push(label);
      logger.warn({ err, label, reportId: String(reportId) }, "report deletion step failed");
    }
  };

  // 1. Fence: reads treat the report as gone from this moment.
  if (!report.deletedAt) {
    await step("fence", () =>
      repos.reports
        .updateOne({ _id: reportId, userId }, { $set: { deletedAt: new Date() } })
        .then(() => undefined),
    );
  }
  // 2. Revoke live shares so recipient reads stop immediately.
  await step("shares", () =>
    repos.shares
      .updateMany(
        { reportId, ownerId: userId, revokedAt: null },
        { $set: { revokedAt: new Date() } },
      )
      .then(() => undefined),
  );
  // 3. Cascade generated records (confirmed medicines are kept).
  await step("labs", () => repos.labs.deleteMany({ reportId, userId }).then(() => undefined));
  await step("corrections", () =>
    repos.labCorrections.deleteMany({ reportId, userId }).then(() => undefined),
  );
  await step("educationCards", () =>
    repos.educationCards.deleteMany({ reportId, userId }).then(() => undefined),
  );
  await step("pendingMentions", () =>
    repos.medications
      .deleteMany({ reportId, userId, source: "ocr", status: "pending" })
      .then(() => undefined),
  );
  // 4. Stored object (mirrors account-deletion outcome semantics).
  const ref = report.storageId
    ? { publicId: report.storageId, resourceType: report.storageResourceType ?? undefined }
    : report.fileUrl
      ? parseStorageRef(report.fileUrl)
      : null;
  if (ref) {
    await step("storage", async () => {
      const outcome = await storage.destroy(
        ref.publicId,
        ref.resourceType ? { resource_type: ref.resourceType } : undefined,
      );
      if (outcome.result && outcome.result !== "ok") {
        throw new Error(`storage destroy did not confirm (${outcome.result})`);
      }
    });
  }
  // 5. Report doc last, only when every prior step succeeded.
  if (failures.length === 0) {
    await step("report", () =>
      repos.reports.deleteOne({ _id: reportId, userId }).then(() => undefined),
    );
  }
  return { failures };
}
