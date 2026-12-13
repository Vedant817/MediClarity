// DPDP erasure (Goal 6/7): true account deletion.
// Order matters: the Clerk identity is deleted FIRST (fail => abort with
// nothing purged, fully retryable), then stored objects are destroyed
// (best-effort, failures counted), then every user-scoped DB collection
// is purged, then the user's audit chain is removed and replaced by a
// pseudonymous tombstone in a separate erasure scope - tamper-evident
// proof that erasure happened without retaining the user linkage.
// See ADR-0024 for the audit-retention trade-off.
import { createHmac } from "node:crypto";
import { clerkClient } from "@clerk/nextjs/server";
import connectDB from "./db.ts";
import { serverEnv } from "./env.ts";
import Report from "@/models/report";
import LabResult from "@/models/labResult";
import LabCorrection from "@/models/labCorrection";
import Medication from "@/models/medication";
import EducationCard from "@/models/educationCard";
import Appointment from "@/models/appointment";
import RetestReminder from "@/models/retestReminder";
import LabBrand from "@/models/labBrand";
import Subscription from "@/models/subscription";
import VaultShare from "@/models/vaultShare";
import Conversation from "@/models/conversation";
import ConsentRecord from "@/models/consentRecord";
import UserPreference from "@/models/userPreference";
import UploadSession, { UploadChunk } from "@/models/uploadSession";
import AuditLog from "@/models/auditLog";
import { storage } from "./storage.ts";
import { parseStorageRef } from "./retention.ts";
import { appendAuditEvent } from "./audit-log.ts";
import { logger } from "./logger.ts";

export type DeletionReport = {
  clerkDeleted: boolean;
  storageFailures: number;
  deleted: Record<string, number>;
};

async function defaultDeleteClerkUser(userId: string): Promise<void> {
  const client = await clerkClient();
  await client.users.deleteUser(userId);
}

export function erasureScopeFor(userId: string): string {
  const secret = serverEnv.AUDIT_HASH_SECRET ?? "";
  const digest = createHmac("sha256", secret).update(userId).digest("hex");
  return `erasure:${digest}`;
}

export async function deleteUserAccount(
  userId: string,
  deps: { deleteClerkUser?: (userId: string) => Promise<void> } = {},
): Promise<DeletionReport> {
  await connectDB();
  const deleteClerkUser = deps.deleteClerkUser ?? defaultDeleteClerkUser;

  // 1) Identity first: if this fails we have purged nothing and the
  //    caller can retry. A Clerk 404 (already deleted) is idempotent OK.
  let clerkDeleted = false;
  try {
    await deleteClerkUser(userId);
    clerkDeleted = true;
  } catch (err) {
    const status = (err as { status?: number })?.status;
    if (status !== 404) throw err;
  }

  // 2) Record the request in the user's own chain, then purge everything.
  await appendAuditEvent({
    scope: userId,
    action: "erasure_requested",
    actorId: userId,
    resourceType: "account",
    resourceId: userId,
  }).catch(() => {});

  const reports = await Report.find({ userId }).select({ fileUrl: 1, storageId: 1 }).lean();
  let storageFailures = 0;
  for (const report of reports) {
    const ref = report.storageId ? { publicId: report.storageId } : parseStorageRef(report.fileUrl);
    if (!ref) continue;
    try {
      await storage.destroy(
        ref.publicId,
        ref.resourceType ? { resource_type: ref.resourceType } : undefined,
      );
    } catch (err) {
      storageFailures += 1;
      logger.warn(
        { errName: err instanceof Error ? err.name : "unknown", reportId: String(report._id) },
        "account deletion: storage destroy failed",
      );
    }
  }

  const reportIds = reports.map((r) => r._id);
  const wipe = async (label: string, result: Promise<{ deletedCount?: number }>) => {
    const res = await result.catch(() => ({ deletedCount: undefined }));
    return [label, res.deletedCount ?? 0] as const;
  };
  const entries = await Promise.all([
    wipe("labs", LabResult.deleteMany({ userId }).exec()),
    wipe("corrections", LabCorrection.deleteMany({ userId }).exec()),
    wipe("medications", Medication.deleteMany({ userId }).exec()),
    wipe("educationCards", EducationCard.deleteMany({ userId }).exec()),
    wipe("appointments", Appointment.deleteMany({ patientId: userId }).exec()),
    wipe("retestReminders", RetestReminder.deleteMany({ userId }).exec()),
    wipe("shares", VaultShare.deleteMany({ ownerId: userId }).exec()),
    wipe("conversations", Conversation.deleteMany({ userId }).exec()),
    wipe("consents", ConsentRecord.deleteMany({ userId }).exec()),
    wipe("uploadChunks", UploadChunk.deleteMany({ userId }).exec()),
    wipe("uploadSessions", UploadSession.deleteMany({ userId }).exec()),
    wipe("reports", Report.deleteMany({ userId }).exec()),
  ]);
  const deleted: Record<string, number> = Object.fromEntries(entries);
  deleted.labBrands =
    (
      await LabBrand.deleteMany({ userId })
        .exec()
        .catch(() => ({ deletedCount: 0 }))
    ).deletedCount ?? 0;
  deleted.subscriptions =
    (
      await Subscription.deleteMany({ userId })
        .exec()
        .catch(() => ({ deletedCount: 0 }))
    ).deletedCount ?? 0;
  deleted.preferences =
    (
      await UserPreference.deleteMany({ userId })
        .exec()
        .catch(() => ({ deletedCount: 0 }))
    ).deletedCount ?? 0;
  void reportIds;

  // 3) Remove the user's audit chain; leave a pseudonymous tombstone.
  await AuditLog.deleteMany({ scope: userId });
  await appendAuditEvent({
    scope: erasureScopeFor(userId),
    action: "erasure_completed",
    resourceType: "account",
    resourceId: "erased",
    metadata: { reports: deleted.reports ?? 0, storageFailures },
  }).catch(() => {});
  await appendAuditEvent({
    scope: erasureScopeFor(userId),
    action: "account_deleted",
    resourceType: "account",
    resourceId: "erased",
    metadata: { clerkDeleted },
  }).catch(() => {});

  return { clerkDeleted, storageFailures, deleted };
}
