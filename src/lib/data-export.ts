// DPDP access right (Goal 6/7): full machine-readable export of the
// caller's own data. Hash material is excluded throughout (wave-1 strong
// QA W24): credential hashes (share token/PIN, invite token, callback
// secret), the report content hash (a fingerprint of a medical document),
// and HMAC'd IPs (a persistent pseudonymous identifier) never leave in the
// bundle. The audit chain's own hash/prevHash DO ship: they are integrity
// proofs over the owner's own event log, and stripping them would make the
// exported trail unverifiable. Storage locators (fileUrl, storageId) ship
// because this bundle goes only to the authenticated owner (private,
// no-store).
// Bounded: reports are capped (with an explicit truncation flag) so a
// single request cannot assemble an unbounded payload.
import connectDB from "./db.ts";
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
import AuditLog from "@/models/auditLog";
import BillingProfile from "@/models/billingProfile";
import Invoice from "@/models/invoice";
import CreditLedger from "@/models/creditLedger";
import ReportQuota from "@/models/reportQuota";
import AiUsageCounter from "@/models/aiUsageCounter";
import ApiJob from "@/models/apiJob";
import FeedbackReport from "@/models/feedbackReport";
import VoiceUsage from "@/models/voiceUsage";
import Organization from "@/models/organization";
import Membership from "@/models/membership";
import Profile from "@/models/profile";
import VisitPreparation from "@/models/visitPreparation";
import HealthTask from "@/models/healthTask";
import SubjectGrant from "@/models/subjectGrant";
import SubjectInvitation from "@/models/subjectInvitation";
import MedicalDocument from "@/models/medicalDocument";
import EmergencyCard from "@/models/emergencyCard";
import { appendAuditEvent } from "./audit-log.ts";
import { subjectMongoFilter } from "./subject.ts";
import { createHash } from "node:crypto";

export const EXPORT_REPORT_LIMIT = 1000;

/** D04 resume cursor over reports ordered by (createdAt, _id). */
export type ExportCursor = { createdAtMs: number; id: string };

export function encodeExportCursor(createdAt: Date, id: string): string {
  return Buffer.from(JSON.stringify({ c: createdAt.getTime(), i: id }), "utf8").toString(
    "base64url",
  );
}

export function decodeExportCursor(raw: string): ExportCursor | null {
  try {
    const parsed = JSON.parse(Buffer.from(raw, "base64url").toString("utf8")) as {
      c?: unknown;
      i?: unknown;
    };
    if (typeof parsed.c !== "number" || !Number.isFinite(parsed.c)) return null;
    if (typeof parsed.i !== "string" || !/^[0-9a-fA-F]{24}$/.test(parsed.i)) return null;
    return { createdAtMs: parsed.c, id: parsed.i };
  } catch {
    return null;
  }
}

export async function collectUserExport(
  userId: string,
  options: {
    reportCursor?: ExportCursor | null;
    /**
     * F01: when the vault is on, restrict the bundle to one subject.
     * Reports/labs/corrections/cards/shares/drafts/tasks scope by
     * profileId (shares/cards/corrections via the subject's reports);
     * account-level sections are excluded for non-self subjects and
     * disclosed in manifest.excludedSections. Absent = legacy bundle.
     */
    subject?: import("./subject.ts").ResolvedSubject | null;
  } = {},
) {
  await connectDB();
  const subject = options.subject ?? null;
  const scoped = subject?.vaultEnabled === true;
  const subjFilter = subject ? subjectMongoFilter(subject) : {};
  const includeAccountSections = !scoped || subject?.isSelf === true;
  const excludedSections: string[] = includeAccountSections
    ? []
    : ["conversations", "auditLog", "feedbackReports", "invoices", "apiJobs"];
  const cursor = options.reportCursor ?? null;
  const baseReportFilter = cursor
    ? {
        userId,
        $or: [
          { createdAt: { $gt: new Date(cursor.createdAtMs) } },
          { createdAt: new Date(cursor.createdAtMs), _id: { $gt: cursor.id } },
        ],
      }
    : { userId };
  const reportFilter = scoped ? { $and: [baseReportFilter, subjFilter] } : baseReportFilter;
  const reports = await Report.find(reportFilter)
    .select({ fileHash: 0 })
    .sort({ createdAt: 1, _id: 1 })
    .limit(EXPORT_REPORT_LIMIT + 1)
    .lean();
  const truncated = reports.length > EXPORT_REPORT_LIMIT;
  const boundedReports = truncated ? reports.slice(0, EXPORT_REPORT_LIMIT) : reports;
  const lastBounded = boundedReports[boundedReports.length - 1];
  const nextCursor =
    truncated && lastBounded
      ? encodeExportCursor(new Date(lastBounded.createdAt), String(lastBounded._id))
      : null;
  const reportIds = boundedReports.map((r) => r._id);

  // Per-collection caps so one request cannot assemble an unbounded
  // payload (SysDesign m-3); overflow is reported via truncatedSections.
  const caps = {
    labs: 10_000,
    corrections: 5_000,
    medications: 1_000,
    educationCards: 1_000,
    appointments: 1_000,
    retestReminders: 1_000,
    shares: 500,
    conversations: 1_000,
    consents: 1_000,
    auditLog: 5_000,
    invoices: 500,
    apiJobs: 500,
    feedbackReports: 500,
    visitPreparations: 200,
    healthTasks: 500,
    subjectGrants: 200,
    subjectInvitations: 200,
    medicalDocuments: 500,
    emergencyCards: 50,
  } as const;
  const truncatedSections: string[] = truncated ? ["reports", "labs"] : [];
  const capped = <T>(label: keyof typeof caps, rows: T[]): T[] => {
    if (rows.length > caps[label]) {
      truncatedSections.push(label);
      return rows.slice(0, caps[label]);
    }
    return rows;
  };

  const [
    labsRaw,
    correctionsRaw,
    medicationsRaw,
    educationCardsRaw,
    appointmentsRaw,
    retestRemindersRaw,
    labBrand,
    subscription,
    sharesRaw,
    conversationsRaw,
    consentsRaw,
    preferences,
    billingProfile,
    invoicesRaw,
    creditLedger,
    reportQuotas,
    aiUsageCounters,
    apiJobsRaw,
    feedbackReportsRaw,
    voiceUsages,
    organizations,
    memberships,
    profiles,
    auditEntriesRaw,
    visitPreparationsRaw,
    healthTasksRaw,
    subjectGrantsRaw,
    subjectInvitationsRaw,
    medicalDocumentsRaw,
    emergencyCardsRaw,
  ] = await Promise.all([
    LabResult.find({ userId, reportId: { $in: reportIds } })
      .limit(caps.labs + 1)
      .lean(),
    LabCorrection.find(
      scoped
        ? { userId, state: { $ne: "pending" }, reportId: { $in: reportIds } }
        : { userId, state: { $ne: "pending" } },
    )
      .limit(caps.corrections + 1)
      .lean(),
    Medication.find(scoped ? { $and: [{ userId }, subjFilter] } : { userId })
      .limit(caps.medications + 1)
      .lean(),
    EducationCard.find(scoped ? { userId, reportId: { $in: reportIds } } : { userId })
      .limit(caps.educationCards + 1)
      .lean(),
    Appointment.find(scoped ? { $and: [{ patientId: userId }, subjFilter] } : { patientId: userId })
      .limit(caps.appointments + 1)
      .lean(),
    RetestReminder.find(scoped ? { $and: [{ userId }, subjFilter] } : { userId })
      .limit(caps.retestReminders + 1)
      .lean(),
    LabBrand.findOne({ userId }).lean(),
    Subscription.findOne({ userId }).lean(),
    VaultShare.find(
      scoped ? { ownerId: userId, reportId: { $in: reportIds } } : { ownerId: userId },
    )
      .select({ tokenHash: 0, pinHash: 0 })
      .limit(caps.shares + 1)
      .lean(),
    Conversation.find({ userId })
      .limit(caps.conversations + 1)
      .lean(),
    ConsentRecord.find({ userId })
      .select({ ipHash: 0 })
      .sort({ capturedAt: 1 })
      .limit(caps.consents + 1)
      .lean(),
    UserPreference.findOne({ userId }).lean(),
    BillingProfile.findOne({ userId }).lean(),
    Invoice.find({ userId })
      .select({ subscriptionId: 0 })
      .limit(caps.invoices + 1)
      .lean(),
    CreditLedger.findOne({ userId }).lean(),
    ReportQuota.find({ userId }).lean(),
    AiUsageCounter.find({ userId }).lean(),
    ApiJob.find({ userId })
      .select({ callbackSecretHash: 0 })
      .limit(caps.apiJobs + 1)
      .lean(),
    FeedbackReport.find({ userId })
      .limit(caps.feedbackReports + 1)
      .lean(),
    VoiceUsage.find({ userId }).lean(),
    Organization.find({ ownerUserId: userId }).lean(),
    Membership.find({ userId }).select({ inviteTokenHash: 0 }).lean(),
    Profile.find({ ownerUserId: userId }).lean(),
    AuditLog.find({ scope: userId })
      .select({ ipHash: 0 })
      .sort({ seq: 1 })
      .limit(caps.auditLog + 1)
      .lean(),
    VisitPreparation.find(scoped ? { $and: [{ userId }, subjFilter] } : { userId })
      .sort({ updatedAt: 1 })
      .limit(caps.visitPreparations + 1)
      .lean(),
    HealthTask.find(scoped ? { $and: [{ userId }, subjFilter] } : { userId })
      .sort({ createdAt: 1 })
      .limit(caps.healthTasks + 1)
      .lean(),
    // F01: grants where the caller is grantor (they granted access to an
    // alter ego's records). Grants made TO the caller are the grantor's
    // records about their subjects and export with the grantor instead.
    SubjectGrant.find({ subjectOwnerUserId: userId })
      .sort({ createdAt: 1 })
      .limit(caps.subjectGrants + 1)
      .lean(),
    // Token hashes are excluded from the bundle (digests of bearer
    // secrets never export); the invitation lifecycle rows do.
    SubjectInvitation.find({ subjectOwnerUserId: userId })
      .select({ tokenHash: 0 })
      .sort({ createdAt: 1 })
      .limit(caps.subjectInvitations + 1)
      .lean(),
    MedicalDocument.find(scoped ? { $and: [{ userId }, subjFilter] } : { userId })
      .sort({ createdAt: 1 })
      .limit(caps.medicalDocuments + 1)
      .lean(),
    EmergencyCard.find(scoped ? { $and: [{ userId }, subjFilter] } : { userId })
      .sort({ createdAt: 1 })
      .limit(caps.emergencyCards + 1)
      .lean(),
  ]);
  const labs = capped("labs", labsRaw);
  const corrections = capped("corrections", correctionsRaw);
  const medications = capped("medications", medicationsRaw);
  const educationCards = capped("educationCards", educationCardsRaw);
  const appointments = capped("appointments", appointmentsRaw);
  const retestReminders = capped("retestReminders", retestRemindersRaw);
  const shares = capped("shares", sharesRaw);
  const conversations = capped("conversations", conversationsRaw);
  const consents = capped("consents", consentsRaw);
  const auditEntries = capped("auditLog", auditEntriesRaw);
  const invoices = capped("invoices", invoicesRaw);
  const apiJobs = capped("apiJobs", apiJobsRaw);
  const feedbackReports = capped("feedbackReports", feedbackReportsRaw);
  const visitPreparations = capped("visitPreparations", visitPreparationsRaw);
  const healthTasks = capped("healthTasks", healthTasksRaw);
  const subjectGrants = capped("subjectGrants", subjectGrantsRaw);
  const subjectInvitations = capped("subjectInvitations", subjectInvitationsRaw);
  const medicalDocuments = capped("medicalDocuments", medicalDocumentsRaw);
  const emergencyCards = capped("emergencyCards", emergencyCardsRaw);

  // F01: account-level sections carry no subject binding — excluded
  // wholesale for non-self subject bundles (disclosed below).
  if (!includeAccountSections) {
    conversations.length = 0;
    auditEntries.length = 0;
    feedbackReports.length = 0;
    invoices.length = 0;
    apiJobs.length = 0;
    reportQuotas.length = 0;
    aiUsageCounters.length = 0;
    voiceUsages.length = 0;
  }

  await appendAuditEvent({
    scope: userId,
    action: "data_exported",
    actorId: userId,
    resourceType: "account",
    resourceId: userId,
    metadata: { reports: boundedReports.length, truncated, truncatedSections },
  }).catch(() => {});

  // D04 manifest: per-section counts + sha256 checksums so a resumed
  // or truncated bundle can be verified section by section, plus the
  // originals statement (files are downloaded per report, never
  // silently omitted from a "complete" claim).
  const sectionRows: Record<string, unknown[]> = {
    reports: boundedReports,
    labs,
    corrections,
    medications,
    educationCards,
    appointments,
    retestReminders,
    shares,
    conversations,
    consents,
    auditLog: auditEntries,
    invoices,
    apiJobs,
    feedbackReports,
    visitPreparations,
    healthTasks,
    subjectGrants,
    subjectInvitations,
    medicalDocuments,
    emergencyCards,
  };
  const manifest = {
    generatedAt: new Date().toISOString(),
    sections: Object.fromEntries(
      Object.entries(sectionRows).map(([name, rows]) => [
        name,
        {
          count: rows.length,
          sha256: createHash("sha256").update(JSON.stringify(rows)).digest("hex"),
        },
      ]),
    ),
    truncatedSections,
    subject: scoped
      ? { profileId: subject?.subjectProfileId ?? null, isSelf: subject?.isSelf ?? true }
      : null,
    excludedSections,
    originals: {
      included: false,
      reason:
        "Original files are downloaded per report from your account; this bundle contains structured data and metadata only.",
      inaccessible: boundedReports.filter((r) => !r.storageId && !r.fileUrl).length,
    },
    nextCursor,
  };

  return {
    exportedAt: new Date().toISOString(),
    userId,
    truncated,
    truncatedSections,
    manifest,
    nextCursor,
    subject: scoped
      ? { profileId: subject?.subjectProfileId ?? null, isSelf: subject?.isSelf ?? true }
      : null,
    preferences: includeAccountSections ? (preferences ?? null) : null,
    consents,
    reports: boundedReports,
    labs,
    corrections,
    medications,
    educationCards,
    appointments,
    retestReminders,
    labBrand: includeAccountSections ? (labBrand ?? null) : null,
    subscription:
      includeAccountSections && subscription
        ? {
            plan: subscription.plan,
            status: subscription.status,
            provider: subscription.provider,
            currentPeriodEnd: subscription.currentPeriodEnd ?? null,
            cancelAtPeriodEnd: subscription.cancelAtPeriodEnd ?? null,
          }
        : null,
    shares,
    conversations,
    auditLog: auditEntries,
    billingProfile: includeAccountSections ? (billingProfile ?? null) : null,
    invoices,
    creditLedger: includeAccountSections ? (creditLedger ?? null) : null,
    reportQuotas,
    aiUsageCounters,
    apiJobs,
    feedbackReports,
    voiceUsages,
    organizations,
    memberships,
    profiles,
    visitPreparations,
    healthTasks,
    subjectGrants,
    subjectInvitations,
    medicalDocuments,
    emergencyCards,
  };
}
