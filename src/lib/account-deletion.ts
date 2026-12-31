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
import LlmUsageRecord from "@/models/llmUsage";
import ApiKey from "@/models/apiKey";
import ApiRateBucket from "@/models/apiRateBucket";
import ApiJob from "@/models/apiJob";
import FeedbackReport from "@/models/feedbackReport";
import VoiceUsage from "@/models/voiceUsage";
import VoiceConversationSeed from "@/models/voiceConversationSeed";
import DeletionReceipt from "@/models/deletionReceipt";
import ChatTurnClaim from "@/models/chatTurnClaim";
import Organization from "@/models/organization";
import VisitPreparation from "@/models/visitPreparation";
import HealthTask from "@/models/healthTask";
import SubjectGrant from "@/models/subjectGrant";
import SubjectInvitation from "@/models/subjectInvitation";
import MedicalDocument from "@/models/medicalDocument";
import EmergencyCard from "@/models/emergencyCard";
import Membership from "@/models/membership";
import Profile from "@/models/profile";
import KeyRing from "@/models/keyRing";
import { getEnvelopeCrypto, isCiphertext } from "../server/repositories/encryption-hooks.ts";
import { storage } from "./storage.ts";
import { getStripe } from "./stripe.ts";
import { cancelRazorpaySubscription } from "./billing/razorpay.ts";
import { parseStorageRef } from "./retention.ts";
import { appendAuditEvent } from "./audit-log.ts";
import { discardS3SessionChunks } from "./upload-session.ts";
import { logger } from "./logger.ts";

export type DeletionReport = {
  clerkDeleted: boolean;
  storageFailures: number;
  deleted: Record<string, number>;
  failures: string[];
  receiptId?: string | null;
};

async function defaultDeleteClerkUser(userId: string): Promise<void> {
  // Dynamic import: bare-Node operator scripts (erase-user.mjs) inject
  // their own REST deleter and must not need the Clerk SDK's bundler-style
  // subpath resolution to load this module (SysDesign recheck M-3).
  const { clerkClient } = await import("@clerk/nextjs/server");
  const client = await clerkClient();
  await client.users.deleteUser(userId);
}

export function erasureScopesFor(userId: string): string[] {
  const current = serverEnv.AUDIT_HASH_SECRET?.trim();
  if (!current && serverEnv.NODE_ENV === "production") {
    throw new Error("AUDIT_HASH_SECRET is required for erasure scope checks (N5)");
  }
  const activeSecret = current ?? "";
  const scopes = [`erasure:${createHmac("sha256", activeSecret).update(userId).digest("hex")}`];
  const previous = serverEnv.AUDIT_HASH_SECRET_PREVIOUS?.trim();
  if (previous && previous !== activeSecret) {
    scopes.push(`erasure:${createHmac("sha256", previous).update(userId).digest("hex")}`);
  }
  return scopes;
}

export async function isUserErased(userId: string): Promise<boolean> {
  await connectDB();
  const tombstone = await AuditLog.findOne({ scope: { $in: erasureScopesFor(userId) } })
    .select({ _id: 1 })
    .lean();
  return Boolean(tombstone);
}

export function erasureScopeFor(userId: string): string {
  return erasureScopesFor(userId)[0];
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

  const failures: string[] = [];

  // 1b) Cancel paid provider subscriptions first (SysDesign M-2): erasure
  // must not leave billing running, and post-erasure webhooks are guarded
  // by isUserErased. Failures are recorded and surfaced, never silent;
  // they do not block erasure (an operator can cancel provider-side).
  const sub = await Subscription.findOne({ userId })
    .select({ provider: 1, stripeSubscriptionId: 1, razorpaySubscriptionId: 1 })
    .lean();
  const providerSubIds = {
    stripe: sub?.stripeSubscriptionId ?? null,
    razorpay: sub?.razorpaySubscriptionId ?? null,
  };
  if (sub) {
    try {
      if (sub.provider === "stripe" && sub.stripeSubscriptionId) {
        await getStripe().subscriptions.cancel(sub.stripeSubscriptionId);
      } else if (sub.provider === "razorpay" && sub.razorpaySubscriptionId) {
        await cancelRazorpaySubscription(sub.razorpaySubscriptionId);
      }
    } catch (err) {
      failures.push("providerCancel");
      logger.error(
        { errName: err instanceof Error ? err.name : "unknown", provider: sub.provider },
        "account deletion: provider subscription cancel failed",
      );
    }
  }

  // 2) Record the request in the user's own chain, then purge everything.
  await appendAuditEvent({
    scope: userId,
    action: "erasure_requested",
    actorId: userId,
    resourceType: "account",
    resourceId: userId,
  }).catch(() => {});

  const reports = await Report.find({ userId })
    .select({ fileUrl: 1, storageId: 1, storageResourceType: 1 })
    .lean();
  let storageFailures = 0;
  const storageFailedReportIds: string[] = [];
  for (const report of reports) {
    let resolvedFileUrl = report.fileUrl;
    if (resolvedFileUrl && isCiphertext(resolvedFileUrl) && serverEnv.KMS_PROVIDER) {
      try {
        resolvedFileUrl = (
          await getEnvelopeCrypto().decrypt(userId, resolvedFileUrl, {
            orgId: userId,
            collection: "reports",
            field: "fileUrl",
            docId: String(report._id),
            schemaVersion: 1,
          })
        ).toString("utf8");
      } catch {
        storageFailures += 1;
        storageFailedReportIds.push(String(report._id));
        failures.push(`storage:decrypt:${String(report._id)}`);
        continue;
      }
    }
    const ref = report.storageId
      ? { publicId: report.storageId, resourceType: report.storageResourceType }
      : resolvedFileUrl
        ? parseStorageRef(resolvedFileUrl)
        : null;
    if (!ref) continue;
    try {
      const outcome = await storage.destroy(
        ref.publicId,
        ref.resourceType ? { resource_type: ref.resourceType } : undefined,
      );
      // Cloudinary destroy reports {result:"not found"} instead of throwing
      // for a wrong resource_type - that is an orphan, not success (M-5).
      if (outcome.result && outcome.result !== "ok") {
        storageFailures += 1;
        storageFailedReportIds.push(String(report._id));
        failures.push(`storage:${String(report._id)}`);
        logger.warn(
          { reportId: String(report._id), outcome: outcome.result },
          "account deletion: storage destroy did not confirm",
        );
      }
    } catch (err) {
      storageFailures += 1;
      storageFailedReportIds.push(String(report._id));
      failures.push(`storage:${String(report._id)}`);
      logger.warn(
        { errName: err instanceof Error ? err.name : "unknown", reportId: String(report._id) },
        "account deletion: storage destroy failed",
      );
    }
  }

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
  // S3-staged resumable chunks live in the bucket, outside Mongo: delete
  // them before the uploadSessions wipe below, or erasure would orphan
  // PHI bytes with no session left to route a later cleanup. Best-effort
  // like the report-object destroys above; failures are logged. (Session
  // ids are gone after the wipe, so a failed delete here leaves objects
  // for the bucket's uploads/ lifecycle rule - see F-SU-30 residual.)
  const s3ChunkSessions = await UploadSession.find({ userId, storageBackend: "s3" })
    .select("_id storageBackend chunkCount")
    .lean()
    .catch(() => []);
  const chunkResults = await Promise.allSettled(
    s3ChunkSessions.map((session) => discardS3SessionChunks(session)),
  );
  for (const result of chunkResults) {
    if (result.status === "rejected") {
      logger.warn(
        { errName: result.reason instanceof Error ? result.reason.name : "unknown" },
        "account deletion: staged S3 chunk delete failed",
      );
    }
  }
  const entries = await Promise.all([
    wipe("apiRateBuckets", () => ApiRateBucket.deleteMany({ apiKeyId: { $in: apiKeyIds } }).exec()),
    wipe("apiKeys", () => ApiKey.deleteMany({ userId }).exec()),
    wipe("labs", () => LabResult.deleteMany({ userId }).exec()),
    wipe("corrections", () => LabCorrection.deleteMany({ userId }).exec()),
    wipe("medications", () => Medication.deleteMany({ userId }).exec()),
    wipe("educationCards", () => EducationCard.deleteMany({ userId }).exec()),
    wipe("appointments", () => Appointment.deleteMany({ patientId: userId }).exec()),
    wipe("visitPreparations", () => VisitPreparation.deleteMany({ userId }).exec()),
    wipe("healthTasks", () => HealthTask.deleteMany({ userId }).exec()),
    wipe("subjectGrants", () =>
      SubjectGrant.deleteMany({
        $or: [{ subjectOwnerUserId: userId }, { granteeUserId: userId }],
      }).exec(),
    ),
    wipe("subjectInvitations", () =>
      SubjectInvitation.deleteMany({
        $or: [{ subjectOwnerUserId: userId }, { acceptedByUserId: userId }],
      }).exec(),
    ),
    // F08 documents: destroy stored originals first (best effort,
    // counted), then remove the rows.
    wipe("emergencyCards", () => EmergencyCard.deleteMany({ userId }).exec()),
    wipe("medicalDocuments", async () => {
      const docs = await MedicalDocument.find({ userId })
        .select("storageId storageResourceType")
        .lean();
      for (const doc of docs) {
        if (!doc.storageId) continue;
        try {
          const outcome = await storage.destroy(
            doc.storageId,
            doc.storageResourceType ? { resource_type: doc.storageResourceType } : undefined,
          );
          if (outcome.result && outcome.result !== "ok") {
            failures.push("storage:medical-document");
          }
        } catch {
          failures.push("storage:medical-document");
        }
      }
      return MedicalDocument.deleteMany({ userId }).exec();
    }),
    wipe("retestReminders", () => RetestReminder.deleteMany({ userId }).exec()),
    wipe("shares", () => VaultShare.deleteMany({ ownerId: userId }).exec()),
    wipe("conversations", () => Conversation.deleteMany({ userId }).exec()),
    wipe("voiceConversationSeeds", () => VoiceConversationSeed.deleteMany({ userId }).exec()),
    wipe("chatTurnClaims", () => ChatTurnClaim.deleteMany({ userId }).exec()),
    wipe("consents", () => ConsentRecord.deleteMany({ userId }).exec()),
    wipe("uploadChunks", () => UploadChunk.deleteMany({ userId }).exec()),
    wipe("uploadSessions", () => UploadSession.deleteMany({ userId }).exec()),
    // Reports whose objects could not be destroyed stay in the DB so an
    // operator retry (erase-user.mjs) can find and destroy them later.
    wipe("reports", () =>
      Report.deleteMany({ userId, _id: { $nin: storageFailedReportIds } }).exec(),
    ),
    wipe("billingProfiles", () => BillingProfile.deleteMany({ userId }).exec()),
    wipe("invoices", () => Invoice.deleteMany({ userId }).exec()),
    wipe("creditLedger", () => CreditLedger.deleteMany({ userId }).exec()),
    wipe("reportQuotas", () => ReportQuota.deleteMany({ userId }).exec()),
    wipe("aiUsageCounters", () => AiUsageCounter.deleteMany({ userId }).exec()),
    wipe("llmUsage", () => LlmUsageRecord.deleteMany({ userId }).exec()),
    wipe("labBrands", () => LabBrand.deleteMany({ userId }).exec()),
    wipe("subscriptions", () => Subscription.deleteMany({ userId }).exec()),
    wipe("preferences", () => UserPreference.deleteMany({ userId }).exec()),
    wipe("apiJobs", () => ApiJob.deleteMany({ userId }).exec()),
    wipe("feedbackReports", () => FeedbackReport.deleteMany({ userId }).exec()),
    wipe("voiceUsages", () => VoiceUsage.deleteMany({ userId }).exec()),
    wipe("memberships", () => Membership.deleteMany({ userId }).exec()),
    wipe("profiles", () => Profile.deleteMany({ ownerUserId: userId }).exec()),
    // Personal orgs belong solely to this user; multi-member orgs require explicit transfer.
    wipe("personalOrganizations", () =>
      Organization.deleteMany({ ownerUserId: userId, kind: "personal" }).exec(),
    ),
  ]);
  const deleted: Record<string, number> = Object.fromEntries(entries);

  // Crypto-shred tenant DEKs strictly AFTER storage deletion and report wipes
  // succeed so a retryable failure still retains the DEK to decrypt fileUrl.
  if (storageFailures === 0 && !failures.includes("reports")) {
    const [, shreddedCount] = await wipe("keyrings", async () => {
      if (serverEnv.KMS_PROVIDER) {
        return getEnvelopeCrypto().shredTenant(userId);
      }
      return KeyRing.deleteMany({ tenantId: userId }).exec();
    });
    deleted.keyrings = shreddedCount;
  } else {
    failures.push("keyrings:deferred_until_storage_and_reports_clean");
    deleted.keyrings = 0;
  }
  // Known residual gap (tracked in FINDINGS.md / DPDP README): Cloudflare Durable Object
  // `patient_session_context` SQLite rows are not yet erased by this call.

  // Capture the erased chain's head BEFORE deletion so the tombstone can
  // prove which chain was removed (SysDesign m-5), then remove ONLY the user's
  // own scope chain; pseudonymize foreign/org chain actorIds in place so shared
  // hash-chain integrity (seq/prevHash) is never broken.
  const erasedHead = await AuditLog.findOne({ scope: userId, seq: { $exists: true } })
    .sort({ seq: -1 })
    .select({ seq: 1, hash: 1 })
    .lean();
  const scope = erasureScopeFor(userId);
  await AuditLog.deleteMany({ scope: userId });
  await AuditLog.updateMany(
    { actorId: userId, scope: { $nin: [userId, ...erasureScopesFor(userId)] } },
    { $set: { actorId: "erased" } },
  );
  if (failures.length === 0) {
    await appendAuditEvent({
      scope,
      action: "erasure_completed",
      resourceType: "account",
      resourceId: "erased",
      metadata: {
        reports: deleted.reports ?? 0,
        storageFailures,
        erasedHeadSeq: erasedHead?.seq ?? null,
        erasedHeadHash: erasedHead?.hash ?? null,
      },
    }).catch(() => {
      failures.push("tombstone:erasure_completed");
    });
  }
  await appendAuditEvent({
    scope,
    action: "account_deleted",
    resourceType: "account",
    resourceId: "erased",
    // Provider subscription ids are recorded so an operator can cancel
    // manually at the provider if the automated cancel failed (the
    // Subscription row itself is purged above, so retry cannot re-derive it).
    metadata: { clerkDeleted, failures, storageFailures, providerSubIds },
  }).catch(() => {
    failures.push("tombstone:account_deleted");
  });

  // D05: durable closure receipt (also returned to the caller). Written
  // after all wipes so the receipt itself survives erasure; created
  // before Clerk deletion completes is impossible here (flow order),
  // so a partial receipt still names what remains pending.
  let receiptId: string | null = null;
  try {
    const receipt = await DeletionReceipt.create({
      userId,
      status: failures.length === 0 && storageFailures === 0 ? "completed" : "partial",
      failures: [...failures],
      storageFailures,
      clerkDeleted,
      deletedCounts: deleted,
    });
    receiptId = String(receipt._id);
  } catch {
    failures.push("receipt:create_failed");
  }

  return { clerkDeleted, storageFailures, deleted, failures, receiptId };
}
