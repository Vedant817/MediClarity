import { logger } from "@/lib/logger";
import { NextResponse } from "next/server";
import connectDB from "@/lib/db";
import Report from "@/models/report";
import Appointment from "@/models/appointment";
import { auth } from "@clerk/nextjs/server";
import LabResult from "@/models/labResult";
import LabCorrection from "@/models/labCorrection";
import Medication from "@/models/medication";
import { getReportQuota } from "@/lib/report-quota";
import { isFeatureEnabled } from "@/lib/features";

type UserAppointment = {
  _id: string;
  status: string;
  date: string;
};

type AppointmentCount = { _id: string; count: number };

export async function GET() {
  try {
    const { userId } = await auth();
    if (!userId) {
      return NextResponse.json({ error: "User not authenticated" }, { status: 401 });
    }

    await connectDB();

    const today = new Date().toISOString().split("T")[0];

    // Bounded reads only: the dashboard shows five upcoming visits and the
    // counts, never the whole appointment history (which grows forever).
    const [
      recentReports,
      upcomingAppointments,
      appointmentCounts,
      totalReports,
      latestAbnormalLabs,
      activeMedicationCount,
      quota,
    ] = await Promise.all([
      Report.find({ userId })
        .select({ summary: 1, createdAt: 1 })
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

    const abnormalCounts = await LabCorrection.aggregate([
      {
        $match: {
          userId,
          labResultId: { $in: latestAbnormalLabs.map((l) => l._id) },
        },
      },
      { $group: { _id: "$labResultId", count: { $sum: 1 } } },
    ]);
    const abnormalCountByLab = new Map(abnormalCounts.map((c) => [String(c._id), c.count]));
    const latestAbnormalLabsWithCounts = latestAbnormalLabs.map((lab) => ({
      ...lab,
      correctionCount: abnormalCountByLab.get(String(lab._id)) ?? 0,
    }));

    const countOf = (status: string) =>
      appointmentCounts.find((entry) => entry._id === status)?.count ?? 0;
    const totalAppointments = appointmentCounts.reduce((sum, entry) => sum + entry.count, 0);

    return NextResponse.json({
      recentReports,
      upcomingAppointments,
      metrics: {
        totalReports,
        totalAppointments,
        activeAppointments: countOf("scheduled"),
        upcomingAppointments: upcomingAppointments.length,
        completedAppointments: countOf("attended") + countOf("completed"),
      },
      latestAbnormalLabs: latestAbnormalLabsWithCounts,
      activeMedicationCount,
      plan: quota.entitlements.plan,
      reportQuota: { used: quota.used, limit: quota.limit },
    });
  } catch (error) {
    logger.error({ err: error }, "Failed to fetch user data:");
    return NextResponse.json(
      { error: "An error occurred while fetching user data." },
      { status: 500 },
    );
  }
}
