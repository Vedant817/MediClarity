// Shared dashboard payload (Goal 7 perf): the exact queries behind
// GET /api/user-data, extracted so the dashboard page can fetch them
// server-side during RSC render instead of a client waterfall.
import connectDB from "./db.ts";
import Report from "@/models/report";
import Appointment from "@/models/appointment";
import LabResult from "@/models/labResult";
import LabCorrection from "@/models/labCorrection";
import Medication from "@/models/medication";
import { getReportQuota } from "./report-quota.ts";
import { deriveLegacySummaryExcerpts } from "./report-excerpts.ts";
import { tenantRepos } from "@/server/repositories";
import { isFeatureEnabled } from "./features.ts";

export type DashboardPayload = {
  recentReports: Array<{
    _id: string;
    /** Persisted (or legacy-derived) list excerpt — every consumer
     *  only ever displayed an excerpt of the full summary. */
    summaryExcerpt: string;
    createdAt: string;
    reportDate?: string | null;
  }>;
  upcomingAppointments: Array<{
    _id: string;
    providerId: string;
    date: string;
    time?: string;
    reason: string;
    status: string;
  }>;
  metrics: {
    totalReports: number;
    /** Reports created in the current UTC month (quota month) — a real
     * count even for unlimited plans, where reportQuota.used is a 0 sentinel. */
    monthlyReports: number;
    /** Total high/low labs (not just the latest-3 preview list). */
    abnormalLabs: number;
    totalAppointments: number;
    activeAppointments: number;
    upcomingAppointments: number;
    completedAppointments: number;
  };
  latestAbnormalLabs: Array<{
    _id: string;
    canonicalName: string;
    value: number;
    unit?: string;
    ucumUnit?: string;
    canonicalValue?: number;
    confidence?: string;
    correctionCount: number;
    original?: { value: number; unit?: string };
    flag: "high" | "low";
    date: string;
  }>;
  activeMedicationCount: number;
  plan: "free" | "pro" | "lab";
  reportQuota: { used: number; limit: number | null };
};

type UserAppointment = {
  _id: string;
  status: string;
  date: string;
  time?: string;
  reason: string;
  providerId: string;
};

type AppointmentCount = { _id: string; count: number };

export async function getDashboardData(userId: string): Promise<DashboardPayload> {
  await connectDB();
  const today = new Date().toISOString().split("T")[0];

  // Bounded reads only: the dashboard shows five upcoming visits and the
  // counts, never the whole appointment history (which grows forever).
  const monthStart = new Date();
  monthStart.setUTCDate(1);
  monthStart.setUTCHours(0, 0, 0, 0);

  const [
    recentReports,
    upcomingAppointments,
    appointmentCounts,
    totalReports,
    monthlyReports,
    abnormalLabs,
    latestAbnormalLabs,
    activeMedicationCount,
    quota,
  ] = await Promise.all([
    // Excerpt-first (F-SU-166, same pattern as getReports): read
    // only the persisted summaryExcerpt through tenantRepos so
    // envelope-encrypted excerpts decrypt on read; legacy rows
    // derive + backfill below. Full summaries never cross.
    tenantRepos(userId)
      .reports.find({ userId })
      .select({ summaryExcerpt: 1, createdAt: 1, reportDate: 1 })
      .sort({ createdAt: -1 })
      .limit(5)
      .lean(),
    Appointment.find({ patientId: userId, status: "scheduled", date: { $gte: today } })
      .select({ status: 1, date: 1, time: 1, reason: 1, providerId: 1 })
      .sort({ date: 1 })
      .limit(5)
      .lean<UserAppointment[]>(),
    Appointment.aggregate<AppointmentCount>([
      { $match: { patientId: userId } },
      { $group: { _id: "$status", count: { $sum: 1 } } },
    ]),
    Report.countDocuments({ userId }),
    Report.countDocuments({ userId, createdAt: { $gte: monthStart } }),
    LabResult.countDocuments({ userId, flag: { $in: ["high", "low"] } }),
    LabResult.find({ userId, flag: { $in: ["high", "low"] } })
      .select({
        canonicalName: 1,
        value: 1,
        unit: 1,
        ucumUnit: 1,
        canonicalValue: 1,
        confidence: 1,
        original: 1,
        flag: 1,
        date: 1,
      })
      .sort({ date: -1 })
      .limit(3)
      .lean(),
    isFeatureEnabled("medications")
      ? Medication.countDocuments({ userId, status: "active" })
      : Promise.resolve(0),
    getReportQuota(userId),
  ]);

  // Correction counts and legacy excerpt derivation are independent
  // of each other and of the fan-out above — run them together.
  const [abnormalCounts, legacyExcerpts] = await Promise.all([
    LabCorrection.aggregate([
      {
        $match: {
          state: { $ne: "pending" },
          userId,
          labResultId: { $in: latestAbnormalLabs.map((l) => l._id) },
        },
      },
      { $group: { _id: "$labResultId", count: { $sum: 1 } } },
    ]),
    deriveLegacySummaryExcerpts(
      userId,
      recentReports.filter((r) => typeof r.summaryExcerpt !== "string").map((r) => r._id),
    ),
  ]);
  const abnormalCountByLab = new Map(abnormalCounts.map((c) => [String(c._id), c.count]));
  const latestAbnormalLabsWithCounts = latestAbnormalLabs.map((lab) => ({
    _id: String(lab._id),
    canonicalName: lab.canonicalName,
    value: lab.value,
    unit: lab.unit,
    ucumUnit: lab.ucumUnit,
    canonicalValue: lab.canonicalValue,
    confidence: lab.confidence,
    correctionCount: abnormalCountByLab.get(String(lab._id)) ?? 0,
    original: lab.original,
    flag: lab.flag as "high" | "low",
    date: new Date(lab.date).toISOString(),
  }));

  const countOf = (status: string) =>
    appointmentCounts.find((entry) => entry._id === status)?.count ?? 0;
  const totalAppointments = appointmentCounts.reduce((sum, entry) => sum + entry.count, 0);

  return {
    recentReports: recentReports.map((r) => ({
      _id: String(r._id),
      summaryExcerpt:
        typeof r.summaryExcerpt === "string"
          ? r.summaryExcerpt
          : (legacyExcerpts.get(String(r._id)) ?? ""),
      createdAt: new Date(r.createdAt).toISOString(),
      reportDate: r.reportDate ? new Date(r.reportDate).toISOString() : null,
    })),
    upcomingAppointments: upcomingAppointments.map((a) => ({
      _id: String(a._id),
      providerId: a.providerId,
      date: a.date,
      time: a.time,
      reason: a.reason,
      status: a.status,
    })),
    metrics: {
      totalReports,
      monthlyReports,
      abnormalLabs,
      totalAppointments,
      activeAppointments: countOf("scheduled"),
      upcomingAppointments: upcomingAppointments.length,
      completedAppointments: countOf("attended") + countOf("completed"),
    },
    latestAbnormalLabs: latestAbnormalLabsWithCounts,
    activeMedicationCount,
    plan: quota.entitlements.plan,
    reportQuota: { used: quota.used, limit: quota.limit },
  };
}
