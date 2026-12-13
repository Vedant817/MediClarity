// DPDP erasure (Goal 6/7): true account deletion.
// Order matters: the Clerk identity is deleted FIRST (fail => abort with
// nothing purged, fully retryable), then stored objects are destroyed
// (best-effort, failures counted), then every user-scoped DB collection
// is purged, then the user's audit chain is removed and replaced by a
// pseudonymous tombstone in a separate erasure scope - tamper-evident
// proof that erasure happened without retaining the user linkage.
// See ADR-0024 for the audit-retention trade-off.
//
// Partial failures are surfaced, never masked: each collection wipe
// reports its failure, the response lists them, and the
// `erasure_completed` tombstone is only appended when every wipe
// succeeded. Retry after a partial failure is safe: Clerk deletion is
// idempotent (404 = already gone) and this lib can be re-run by an
// operator (scripts/account/erase-user.mjs) without a live session.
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
import BillingProfile from "@/models/billingProfile";
import Invoice from "@/models/invoice";
import CreditLedger from "@/models/creditLedger";
import ReportQuota from "@/models/reportQuota";
import AiUsageCounter from "@/models/aiUsageCounter";
import ApiKey from "@/models/apiKey";
import ApiRateBucket from "@/models/apiRateBucket";
import { storage } from "./storage.ts";
import { parseStorageRef } from "./retention.ts";
import { appendAuditEvent } from "./audit-log.ts";
import { logger } from "./logger.ts";

export type DeletionReport = {
  clerkDeleted: boolean;
  storageFailures: number;
  deleted: Record<string, number>;
  failures: string[];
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

  const failures: string[] = [];
  const wipe = async (label: string, run: () => Promise<{ deletedCount?: number }>) => {
    try {
      const res = await run();
      return [label, res.deletedCount ?? 0] as const;
    } catch (err) {
      failures.push(label);
      logger.error(
        { errName: err instanceof Error ? err.name : "unknown", collection: label },
        "account deletion: collection wipe failed",
      );
      return [label, 0] as const;
    }
  };
  // API keys first (their rate buckets key off the key ids), so a deleted
  // user's credential can never survive erasure (Tech delta MAJOR).
  const apiKeys = await ApiKey.find({ userId }).select({ _id: 1 }).lean();
  const apiKeyIds = apiKeys.map((k) => k._id);
  const entries = await Promise.all([
    wipe("apiRateBuckets", () => ApiRateBucket.deleteMany({ apiKeyId: { $in: apiKeyIds } }).exec()),
    wipe("apiKeys", () => ApiKey.deleteMany({ userId }).exec()),
    wipe("labs", () => LabResult.deleteMany({ userId }).exec()),
    wipe("corrections", () => LabCorrection.deleteMany({ userId }).exec()),
    wipe("medications", () => Medication.deleteMany({ userId }).exec()),
    wipe("educationCards", () => EducationCard.deleteMany({ userId }).exec()),
    wipe("appointments", () => Appointment.deleteMany({ patientId: userId }).exec()),
    wipe("retestReminders", () => RetestReminder.deleteMany({ userId }).exec()),
    wipe("shares", () => VaultShare.deleteMany({ ownerId: userId }).exec()),
    wipe("conversations", () => Conversation.deleteMany({ userId }).exec()),
    wipe("consents", () => ConsentRecord.deleteMany({ userId }).exec()),
    wipe("uploadChunks", () => UploadChunk.deleteMany({ userId }).exec()),
    wipe("uploadSessions", () => UploadSession.deleteMany({ userId }).exec()),
    wipe("reports", () => Report.deleteMany({ userId }).exec()),
    wipe("billingProfiles", () => BillingProfile.deleteMany({ userId }).exec()),
    wipe("invoices", () => Invoice.deleteMany({ userId }).exec()),
    wipe("creditLedger", () => CreditLedger.deleteMany({ userId }).exec()),
    wipe("reportQuotas", () => ReportQuota.deleteMany({ userId }).exec()),
    wipe("aiUsageCounters", () => AiUsageCounter.deleteMany({ userId }).exec()),
    wipe("labBrands", () => LabBrand.deleteMany({ userId }).exec()),
    wipe("subscriptions", () => Subscription.deleteMany({ userId }).exec()),
    wipe("preferences", () => UserPreference.deleteMany({ userId }).exec()),
  ]);
  const deleted: Record<string, number> = Object.fromEntries(entries);

  // 3) Remove the user's audit chain; leave a pseudonymous tombstone.
  //    `erasure_completed` is only claimed when every wipe succeeded;
  //    otherwise the tombstone records the failure honestly and an
  //    operator can re-run this lib (Clerk 404 is idempotent).
  await AuditLog.deleteMany({ scope: userId });
  const scope = erasureScopeFor(userId);
  if (failures.length === 0) {
    await appendAuditEvent({
      scope,
      action: "erasure_completed",
      resourceType: "account",
      resourceId: "erased",
      metadata: { reports: deleted.reports ?? 0, storageFailures },
    }).catch(() => {});
  }
  await appendAuditEvent({
    scope,
    action: "account_deleted",
    resourceType: "account",
    resourceId: "erased",
    metadata: { clerkDeleted, failures, storageFailures },
  }).catch(() => {});

  return { clerkDeleted, storageFailures, deleted, failures };
}
