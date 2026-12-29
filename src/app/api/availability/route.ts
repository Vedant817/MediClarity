import { logger } from "@/lib/logger";
import { NextResponse } from "next/server";
import { isCanonicalAppointmentDate } from "@/lib/appointment-slot";
import { getAvailabilityForDate } from "@/lib/availability";
import { auth } from "@clerk/nextjs/server";
import { tenantRepos } from "@/server/repositories";
import { featureDisabledResponse, isFeatureEnabled } from "@/lib/features";

export async function GET(req: Request) {
  if (!isFeatureEnabled("appointments")) return featureDisabledResponse("appointments");
  try {
    const { userId } = await auth();
    if (!userId) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const { searchParams } = new URL(req.url);
    const providerId = searchParams.get("providerId");
    const date = searchParams.get("date");

    if (!providerId || !date) {
      return NextResponse.json({ error: "Provider ID and date are required" }, { status: 400 });
    }

    if (!isCanonicalAppointmentDate(date)) {
      return NextResponse.json({ error: "Date must be a valid YYYY-MM-DD date" }, { status: 400 });
    }
    const excludeAppointmentId = searchParams.get("excludeAppointmentId")?.trim() || undefined;
    if (excludeAppointmentId && !/^[0-9a-fA-F]{24}$/.test(excludeAppointmentId)) {
      return NextResponse.json({ error: "Invalid appointment id" }, { status: 400 });
    }
    const seek = searchParams.get("seek") === "1";
    const result = await getAvailabilityForDate(providerId, date, { excludeAppointmentId, seek });
    const resolvedDate = result.date;
    const availableTimes = result.availability[resolvedDate].timeSlots
      .filter((slot) => slot.available)
      .map((slot) => slot.time);
    const ownedQuery: Record<string, unknown> = {
      providerId,
      date: resolvedDate,
      status: "scheduled",
    };
    if (excludeAppointmentId) ownedQuery._id = { $ne: excludeAppointmentId };
    const ownedScheduledTimes = await tenantRepos(userId)
      .appointments.find(ownedQuery)
      .distinct("time");
    return NextResponse.json({
      availableTimes,
      ownedScheduledTimes,
      availability: result.availability,
      date: resolvedDate,
      requestedDate: date,
      clinicDays: result.clinicDays,
      usedDefaultHours: result.usedDefaultHours,
    });
  } catch (error) {
    logger.error({ err: error }, "Failed to fetch availability:");
    return NextResponse.json(
      { error: "An error occurred while fetching availability." },
      { status: 500 },
    );
  }
}
