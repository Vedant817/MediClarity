// DPDP access right (Goal 6/7): full machine-readable export of the
// caller's own data. Credential material (share token hashes, provider
// customer/subscription ids) is excluded; storage locators (fileUrl,
// storageId), content hash, and HMAC'd IPs are included because this
// bundle goes only to the authenticated owner (private, no-store).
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
import { appendAuditEvent } from "./audit-log.ts";

export const EXPORT_REPORT_LIMIT = 1000;

export async function collectUserExport(userId: string) {
  await connectDB();
  const reports = await Report.find({ userId })
    .sort({ createdAt: 1 })
    .limit(EXPORT_REPORT_LIMIT + 1)
    .lean();
  const truncated = reports.length > EXPORT_REPORT_LIMIT;
  const boundedReports = truncated ? reports.slice(0, EXPORT_REPORT_LIMIT) : reports;
  const reportIds = boundedReports.map((r) => r._id);

  const [
    labs,
    corrections,
    medications,
    educationCards,
    appointments,
    retestReminders,
    labBrand,
    subscription,
    shares,
    conversations,
    consents,
    preferences,
    auditEntries,
  ] = await Promise.all([
    LabResult.find({ userId, reportId: { $in: reportIds } }).lean(),
    LabCorrection.find({ userId }).lean(),
    Medication.find({ userId }).lean(),
    EducationCard.find({ userId }).lean(),
    Appointment.find({ patientId: userId }).lean(),
    RetestReminder.find({ userId }).lean(),
    LabBrand.findOne({ userId }).lean(),
    Subscription.findOne({ userId }).lean(),
    VaultShare.find({ ownerId: userId }).select({ tokenHash: 0 }).lean(),
    Conversation.find({ userId }).lean(),
    ConsentRecord.find({ userId }).sort({ capturedAt: 1 }).lean(),
    UserPreference.findOne({ userId }).lean(),
    AuditLog.find({ scope: userId }).sort({ seq: 1 }).lean(),
  ]);

  await appendAuditEvent({
    scope: userId,
    action: "data_exported",
    actorId: userId,
    resourceType: "account",
    resourceId: userId,
    metadata: { reports: boundedReports.length, truncated },
  }).catch(() => {});

  return {
    exportedAt: new Date().toISOString(),
    userId,
    truncated,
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
  };
}
