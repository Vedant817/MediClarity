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
import { appendAuditEvent } from "./audit-log.ts";

export const EXPORT_REPORT_LIMIT = 1000;

export async function collectUserExport(userId: string) {
  await connectDB();
  const reports = await Report.find({ userId })
    .select({ fileHash: 0 })
    .sort({ createdAt: 1 })
    .limit(EXPORT_REPORT_LIMIT + 1)
    .lean();
  const truncated = reports.length > EXPORT_REPORT_LIMIT;
  const boundedReports = truncated ? reports.slice(0, EXPORT_REPORT_LIMIT) : reports;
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
  ] = await Promise.all([
    LabResult.find({ userId, reportId: { $in: reportIds } })
      .limit(caps.labs + 1)
      .lean(),
    LabCorrection.find({ userId, state: { $ne: "pending" } })
      .limit(caps.corrections + 1)
      .lean(),
    Medication.find({ userId })
      .limit(caps.medications + 1)
      .lean(),
    EducationCard.find({ userId })
      .limit(caps.educationCards + 1)
      .lean(),
    Appointment.find({ patientId: userId })
      .limit(caps.appointments + 1)
      .lean(),
    RetestReminder.find({ userId })
      .limit(caps.retestReminders + 1)
      .lean(),
    LabBrand.findOne({ userId }).lean(),
    Subscription.findOne({ userId }).lean(),
    VaultShare.find({ ownerId: userId })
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

  await appendAuditEvent({
    scope: userId,
    action: "data_exported",
    actorId: userId,
    resourceType: "account",
    resourceId: userId,
    metadata: { reports: boundedReports.length, truncated, truncatedSections },
  }).catch(() => {});

  return {
    exportedAt: new Date().toISOString(),
    userId,
    truncated,
    truncatedSections,
    preferences: preferences ?? null,
    consents,
    reports: boundedReports,
    labs,
    corrections,
    medications,
    educationCards,
    appointments,
    retestReminders,
    labBrand: labBrand ?? null,
    subscription: subscription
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
    billingProfile: billingProfile ?? null,
    invoices,
    creditLedger: creditLedger ?? null,
    reportQuotas,
    aiUsageCounters,
    apiJobs,
    feedbackReports,
    voiceUsages,
    organizations,
    memberships,
    profiles,
  };
}
