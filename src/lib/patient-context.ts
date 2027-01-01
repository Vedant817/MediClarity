import connectDB from "@/lib/db";
import { clerkClient } from "@clerk/nextjs/server";
import Appointment from "@/models/appointment";
import LabResult from "@/models/labResult";
import LabCorrection from "@/models/labCorrection";
import Medication from "@/models/medication";
import Report from "@/models/report";
import Provider from "@/models/provider";
import UserPreference from "@/models/userPreference";
import { isFeatureEnabled } from "./features.ts";
import {
  getEnvelopeCrypto,
  isCiphertext,
  isFieldEncryptionEnabled,
  phiAad,
} from "../server/repositories/encryption-hooks.ts";

import Profile from "@/models/profile";
import { compactVoiceContext, type VoiceContextPayload } from "./patient-context-compact.ts";
import { notQuarantinedFilter, subjectMongoFilter, type ResolvedSubject } from "./subject.ts";
import { labDisplay, printedReferenceBounds, roundConvertedDisplay } from "./lab-display.ts";

export { compactVoiceContext, type VoiceContextPayload };

const REPORT_LIMIT = 8;
const LAB_LIMIT = 100;
const MEDICATION_LIMIT = 50;
const APPOINTMENT_LIMIT = 20;
const SUMMARY_CHARACTER_LIMIT = 1_800;
const CLERK_PROFILE_TIMEOUT_MS = 1_200;

interface VoicePreferences {
  locale?: string;
  regionProfile?: string;
  dateFormat?: string;
}

function boundedText(value: unknown, maximum: number) {
  if (typeof value !== "string") return null;
  const normalized = value.replace(/\s+/g, " ").trim();
  return normalized ? normalized.slice(0, maximum) : null;
}

/**
 * Safely decrypts T2.4 encrypted fields when KMS is enabled, and omits any
 * undecryptable `v1.` ciphertext so raw ciphertext never reaches the voice LLM
 * or is read aloud to a patient.
 */
async function resolveVoicePhiText(
  value: unknown,
  userId: string,
  collection: string,
  field: string,
  docId: unknown,
  maximum: number,
): Promise<string | null> {
  if (typeof value !== "string") return null;
  if (!isCiphertext(value)) return boundedText(value, maximum);
  if (!isFieldEncryptionEnabled() || docId === undefined || docId === null) return null;
  try {
    const plaintext = await getEnvelopeCrypto().decryptString(
      userId,
      value,
      phiAad(userId, collection, field, String(docId)),
    );
    return boundedText(plaintext, maximum);
  } catch {
    return null;
  }
}

async function fetchClerkDisplayName(userId: string): Promise<string | null> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    const profile = await Promise.race([
      clerkClient()
        .then((client) => client.users.getUser(userId))
        .then((user) => ({ firstName: user.firstName, lastName: user.lastName })),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), CLERK_PROFILE_TIMEOUT_MS);
      }),
    ]);
    if (!profile) return null;
    return boundedText([profile.firstName, profile.lastName].filter(Boolean).join(" "), 100);
  } catch {
    return null;
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

function requireNonEmptyString(value: unknown, field: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new TypeError(`${field} must be a non-empty string`);
  }
  return value;
}

export async function getPatientVoiceContext(
  userId: string,
  voiceLocale?: string,
  subject?: ResolvedSubject,
): Promise<VoiceContextPayload> {
  if (typeof userId !== "string" || userId.length === 0) {
    throw new Error("A user is required to load patient context");
  }
  const safeUserId = requireNonEmptyString(userId, "userId");
  await connectDB();
  const today = new Date().toISOString().slice(0, 10);
  const medsEnabled = isFeatureEnabled("medications");
  // F01: when a vault subject is bound (capability claim), reports and
  // labs scope to that subject; account kinds (medications,
  // appointments, account-holder display name) attach only for
  // self/legacy scope — never guessed across subjects.
  const subjectScoped = subject?.vaultEnabled === true;
  const subjFilter = subject ? subjectMongoFilter(subject) : {};
  const scopedFilter = (extra: Record<string, unknown>) =>
    subjectScoped
      ? { $and: [{ userId: { $eq: safeUserId }, ...extra }, subjFilter, notQuarantinedFilter()] }
      : { userId: { $eq: safeUserId }, ...extra };

  const [
    reports,
    labs,
    medicationHistory,
    appointmentHistory,
    preferences,
    displayName,
    reportCount,
    labCount,
    medicationCount,
    appointmentCount,
  ] = await Promise.all([
    Report.find(scopedFilter({}))
      .select({ summary: 1, reportDate: 1, createdAt: 1, sourceLab: 1 })
      .sort({ reportDate: -1, createdAt: -1 })
      .limit(REPORT_LIMIT)
      .lean(),
    LabResult.find(scopedFilter({}))
      .select({
        canonicalName: 1,
        value: 1,
        unit: 1,
        refMin: 1,
        refMax: 1,
        flag: 1,
        date: 1,
        original: 1,
        confidence: 1,
        normalization: 1,
        ucumUnit: 1,
        canonicalValue: 1,
      })
      .sort({ date: -1 })
      .limit(LAB_LIMIT)
      .lean(),
    medsEnabled
      ? Medication.find(scopedFilter({}))
          .select({ name: 1, dose: 1, frequency: 1, startDate: 1, endDate: 1, status: 1 })
          .sort({ updatedAt: -1 })
          .limit(MEDICATION_LIMIT)
          .lean()
      : Promise.resolve([]),
    Appointment.find(
      subjectScoped
        ? { $and: [{ patientId: { $eq: safeUserId } }, subjFilter] }
        : { patientId: { $eq: safeUserId } },
    )
      .select({ providerId: 1, appointmentType: 1, date: 1, time: 1, status: 1, _id: 0 })
      .sort({ date: -1, time: -1 })
      .limit(APPOINTMENT_LIMIT)
      .lean(),
    UserPreference.findOne({ userId: { $eq: safeUserId } })
      .select({ locale: 1, regionProfile: 1, dateFormat: 1, _id: 0 })
      .lean<VoicePreferences | null>(),
    // F01: non-self subjects are addressed by their profile name, not
    // the account holder's Clerk display name.
    subjectScoped && subject && !subject.isSelf && subject.subjectProfileId
      ? Profile.findById(subject.subjectProfileId)
          .select("displayName")
          .lean()
          .then((p) => p?.displayName ?? null)
      : fetchClerkDisplayName(safeUserId),
    Report.countDocuments(scopedFilter({})),
    LabResult.countDocuments(scopedFilter({})),
    medsEnabled ? Medication.countDocuments(scopedFilter({})) : Promise.resolve(0),
    Appointment.countDocuments(
      subjectScoped
        ? { $and: [{ patientId: { $eq: safeUserId } }, subjFilter] }
        : { patientId: { $eq: safeUserId } },
    ),
  ]);

  // Only issue separate filtered queries when history exceeded the cap, cutting
  // 2 redundant MongoDB round-trips for typical patients.
  const [extraActiveMeds, extraUpcomingAppts] = await Promise.all([
    medsEnabled && medicationCount > MEDICATION_LIMIT
      ? Medication.find(
          subjectScoped
            ? { $and: [{ userId: { $eq: safeUserId }, status: { $eq: "active" } }, subjFilter] }
            : { userId: { $eq: safeUserId }, status: { $eq: "active" } },
        )
          .select({ name: 1, dose: 1, frequency: 1, startDate: 1 })
          .sort({ updatedAt: -1 })
          .limit(MEDICATION_LIMIT)
          .lean()
      : Promise.resolve(null),
    appointmentCount > APPOINTMENT_LIMIT
      ? Appointment.find(
          subjectScoped
            ? {
                $and: [
                  {
                    patientId: { $eq: safeUserId },
                    status: { $eq: "scheduled" },
                    date: { $gte: today },
                  },
                  subjFilter,
                ],
              }
            : {
                patientId: { $eq: safeUserId },
                status: { $eq: "scheduled" },
                date: { $gte: today },
              },
        )
          .select({ providerId: 1, appointmentType: 1, date: 1, time: 1, status: 1, _id: 0 })
          .sort({ date: 1, time: 1 })
          .limit(APPOINTMENT_LIMIT)
          .lean()
      : Promise.resolve(null),
  ]);

  const activeMedsRaw =
    extraActiveMeds ?? medicationHistory.filter((medication) => medication.status === "active");
  const upcomingApptsRaw =
    extraUpcomingAppts ??
    appointmentHistory
      .filter((appointment) => appointment.status === "scheduled" && appointment.date >= today)
      .sort((a, b) => a.date.localeCompare(b.date) || a.time.localeCompare(b.time));

  const providerIds = [
    ...new Set(
      [...upcomingApptsRaw, ...appointmentHistory]
        .map((appointment) => appointment.providerId)
        .filter((id): id is string => typeof id === "string" && id.length > 0),
    ),
  ];
  const providers = providerIds.length
    ? await Provider.find({ id: { $in: providerIds.map((id) => String(id)) } })
        .select({ id: 1, name: 1, specialty: 1, _id: 0 })
        .lean()
    : [];
  const providerById = new Map(providers.map((provider) => [provider.id, provider]));
  const appointmentDetails = (appointment: (typeof appointmentHistory)[number]) => {
    const provider = providerById.get(appointment.providerId);
    return {
      providerName: boundedText(provider?.name, 160),
      specialty: boundedText(provider?.specialty, 120),
      appointmentType: boundedText(appointment.appointmentType, 80),
      date: appointment.date,
      time: appointment.time,
    };
  };

  const [resolvedReports, resolvedMedHistory, resolvedActiveMeds] = await Promise.all([
    Promise.all(
      reports.map(async (report) => ({
        summary: await resolveVoicePhiText(
          report.summary,
          userId,
          "reports",
          "summary",
          report._id,
          SUMMARY_CHARACTER_LIMIT,
        ),
        reportDate: report.reportDate?.toISOString() ?? report.createdAt?.toISOString() ?? null,
        sourceLab: boundedText(report.sourceLab, 160),
      })),
    ),
    Promise.all(
      medicationHistory.map(async (medication) => ({
        name: await resolveVoicePhiText(
          medication.name,
          userId,
          "medications",
          "name",
          medication._id,
          200,
        ),
        dose: boundedText(medication.dose, 100),
        frequency: boundedText(medication.frequency, 160),
        startDate: medication.startDate?.toISOString() ?? null,
        endDate: medication.endDate?.toISOString() ?? null,
        status: medication.status,
      })),
    ),
    Promise.all(
      activeMedsRaw.map(async (medication) => ({
        name: await resolveVoicePhiText(
          medication.name,
          userId,
          "medications",
          "name",
          medication._id,
          200,
        ),
        dose: boundedText(medication.dose, 100),
        frequency: boundedText(medication.frequency, 160),
        startDate: medication.startDate?.toISOString() ?? null,
      })),
    ),
  ]);

  // Committed correction counts per selected lab (same tenant-scoped
  // aggregation the reports endpoint and chatbot route use): legacy rows
  // corrected before the confidence tier existed are only identifiable
  // this way, and the display form must not fall back to their outdated
  // originals (Codex P2 on PR #46).
  const correctionCountByLab = new Map<string, number>();
  if (labs.length > 0) {
    const correctionCounts = await LabCorrection.aggregate<{
      _id: unknown;
      count: number;
    }>([
      {
        $match: {
          labResultId: { $in: labs.map((lab) => lab._id) },
          userId: { $eq: safeUserId },
          state: { $ne: "pending" },
        },
      },
      { $group: { _id: "$labResultId", count: { $sum: 1 } } },
    ]);
    for (const row of correctionCounts) correctionCountByLab.set(String(row._id), row.count);
  }

  return compactVoiceContext({
    generatedAt: new Date().toISOString(),
    displayName,
    preferences: {
      locale: voiceLocale ?? preferences?.locale ?? "en-IN",
      regionProfile: preferences?.regionProfile ?? "GLOBAL",
      dateFormat: preferences?.dateFormat ?? "YYYY-MM-DD",
    },
    recentReports: resolvedReports,
    // Printed form first (wave-1 strong QA W06): the stored value is the
    // normalized SI form, and feeding its raw float (5.4305663) to chat
    // made answers quote converted, unrounded numbers that contradict the
    // paper report. labDisplay mirrors the Labs-tab default exactly;
    // the reference range follows the same printed/corrected choice.
    recentLabs: labs.map((lab) => {
      const correctionCount = correctionCountByLab.get(String(lab._id)) ?? 0;
      const printed = labDisplay(
        {
          value: lab.value,
          unit: lab.unit,
          original: lab.original ?? null,
          ucumUnit: lab.ucumUnit ?? null,
          canonicalValue: lab.canonicalValue ?? null,
          confidence: lab.confidence,
          correctionCount,
          normalization: lab.normalization ?? null,
        },
        "printed",
      );
      const printedNumeric =
        typeof printed.value === "number" ? printed.value : Number(printed.value);
      const corrected = lab.confidence === "corrected" || correctionCount > 0;
      // Printed/corrected values keep their exact precision (the Labs tab
      // shows them verbatim); only legacy normalized floats are rounded.
      const fromOriginal = !corrected && lab.original?.value != null;
      // Bounds stay in the displayed unit (unit-tested helper): original
      // numeric bounds verbatim, refText-only ranges kept when no
      // conversion occurred or inverted via the stored factor, else omitted.
      const bounds = printedReferenceBounds({
        refMin: lab.refMin,
        refMax: lab.refMax,
        original: lab.original ?? null,
        confidence: lab.confidence,
        correctionCount,
        normalization: lab.normalization ?? null,
      });
      return {
        test: boundedText(lab.canonicalName, 160),
        value: Number.isFinite(printedNumeric)
          ? corrected || fromOriginal
            ? printedNumeric
            : roundConvertedDisplay(printedNumeric)
          : lab.value,
        unit: boundedText(printed.unit || lab.unit, 40),
        referenceRange: bounds,
        flag: lab.flag,
        date: lab.date.toISOString(),
      };
    }),
    recordCounts: { reportCount, labCount, medicationCount, appointmentCount },
    medicationHistory: resolvedMedHistory,
    activeMedications: resolvedActiveMeds,
    appointmentHistory: appointmentHistory.map((appointment) => ({
      ...appointmentDetails(appointment),
      status: boundedText(appointment.status, 40),
    })),
    upcomingAppointments: upcomingApptsRaw.map(appointmentDetails),
  });
}
