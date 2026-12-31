import { auth } from "@clerk/nextjs/server";
import { z } from "zod";
import connectDB from "@/lib/db";
import { logger } from "@/lib/logger";
import { tenantRepos } from "@/server/repositories";
import {
  isCanonicalAppointmentDate,
  isCanonicalAppointmentTime,
  normalizeAppointmentTime,
} from "@/lib/appointment-slot";
import { getAvailability } from "@/lib/availability";
import { PATIENT_SETTABLE_STATUSES } from "@/lib/appointments";
import { featureDisabledResponse, isFeatureEnabled } from "@/lib/features";
import { appointmentTypeIds } from "@/lib/data";
import { resolveSubject, subjectMongoFilter, SubjectAccessError } from "@/lib/subject";

// REST twin of the server actions in src/actions/appointment.ts for
// native clients (mobile app, ADR-0047): server actions require RSC
// framing, so the mobile app needs plain JSON endpoints. Semantics are
// intentionally identical: same zod schema, same slot-availability
// check, same conditional status transitions, tenant-scoped repos.

const createSchema = z.object({
  providerId: z.string().min(1),
  appointmentType: z.enum(appointmentTypeIds),
  date: z.string().refine(isCanonicalAppointmentDate, "Date must be a valid YYYY-MM-DD date"),
  time: z
    .string()
    .transform(normalizeAppointmentTime)
    .refine(isCanonicalAppointmentTime, "Time must be one of the available appointment slots"),
  reason: z.string().trim().min(10).max(500),
  preVisitRequirements: z.array(z.string().max(200)).max(20).optional(),
  // F01: subject profile this appointment is for (write-resolved).
  profileId: z.string().trim().max(64).optional(),
});

const patchSchema = z.object({
  id: z.string().regex(/^[0-9a-fA-F]{24}$/, "Invalid appointment id"),
  status: z.enum(PATIENT_SETTABLE_STATUSES).optional(),
  date: z
    .string()
    .refine(isCanonicalAppointmentDate, "Date must be a valid YYYY-MM-DD date")
    .optional(),
  time: z
    .string()
    .transform(normalizeAppointmentTime)
    .refine(isCanonicalAppointmentTime, "Time must be one of the available appointment slots")
    .optional(),
});

function zodMessage(error: z.ZodError): string {
  return error.issues.map((issue) => issue.message).join(", ");
}

export async function GET(request?: Request) {
  if (!isFeatureEnabled("appointments")) return featureDisabledResponse("appointments");
  const { userId } = await auth();
  if (!userId) return Response.json({ error: "Unauthorized" }, { status: 401 });
  await connectDB();
  // F01 subject scope (deny-by-default; grantee read-only).
  let subject: Awaited<ReturnType<typeof resolveSubject>>;
  try {
    subject = await resolveSubject(
      userId,
      request ? new URL(request.url).searchParams.get("profile") : null,
    );
  } catch (error) {
    if (error instanceof SubjectAccessError) {
      return Response.json({ error: "Not found" }, { status: 404 });
    }
    throw error;
  }
  const subjFilter = subjectMongoFilter(subject);
  // Scoped repo keys appointments by patientId (see actions/appointment.ts).
  const appointments = await tenantRepos(subject.subjectOwnerUserId)
    .appointments.find(
      Object.keys(subjFilter).length > 0
        ? { $and: [{ patientId: subject.subjectOwnerUserId }, subjFilter] }
        : {},
    )
    .sort({ date: -1, time: -1 })
    .limit(100)
    .lean();
  return Response.json({ appointments });
}

export async function POST(request: Request) {
  if (!isFeatureEnabled("appointments")) return featureDisabledResponse("appointments");
  const { userId } = await auth();
  if (!userId) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const parsed = createSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return Response.json({ error: zodMessage(parsed.error) }, { status: 400 });
  }
  try {
    await connectDB();
    // F01: creation is a write — grantees denied before slot checks.
    let subject: Awaited<ReturnType<typeof resolveSubject>>;
    try {
      subject = await resolveSubject(userId, parsed.data.profileId ?? null, { forWrite: true });
    } catch (error) {
      if (error instanceof SubjectAccessError) {
        return Response.json({ error: "Not found" }, { status: 404 });
      }
      throw error;
    }
    const availability = await getAvailability(parsed.data.providerId, parsed.data.date);
    const selectedSlot = availability[parsed.data.date]?.timeSlots.find(
      (slot) => slot.time === parsed.data.time,
    );
    if (!selectedSlot?.available) {
      return Response.json(
        { error: "This time slot is no longer available. Please select another." },
        { status: 409 },
      );
    }
    const { profileId: _profileId, ...appointmentFields } = parsed.data;
    void _profileId;
    const appointment = await tenantRepos(subject.subjectOwnerUserId).appointments.create({
      ...appointmentFields,
      patientId: subject.subjectOwnerUserId,
      profileId: subject.vaultEnabled ? subject.subjectProfileId : null,
      status: "scheduled",
    });
    return Response.json({ appointment }, { status: 201 });
  } catch (error) {
    logger.error({ err: error }, "Appointment creation error (REST):");
    if (typeof error === "object" && error !== null && "code" in error && error.code === 11000) {
      return Response.json(
        { error: "This time slot is no longer available. Please select another." },
        { status: 409 },
      );
    }
    return Response.json({ error: "Failed to create appointment" }, { status: 500 });
  }
}

export async function PATCH(request: Request) {
  if (!isFeatureEnabled("appointments")) return featureDisabledResponse("appointments");
  const { userId } = await auth();
  if (!userId) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const parsed = patchSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return Response.json({ error: zodMessage(parsed.error) }, { status: 400 });
  }
  const { id, status, date, time } = parsed.data;
  if (!status && !(date && time)) {
    return Response.json(
      { error: "Provide a status, or a new date and time to reschedule." },
      { status: 400 },
    );
  }
  try {
    await connectDB();
    const repos = tenantRepos(userId);

    if (status) {
      const updated = await repos.appointments.findOneAndUpdate(
        { _id: id, status: "scheduled" },
        { $set: { status } },
        { new: true },
      );
      if (!updated) {
        const exists = await repos.appointments.exists({ _id: id });
        return Response.json(
          {
            error: exists
              ? "Only scheduled visits can be updated. This visit already has an outcome."
              : "Appointment not found",
          },
          { status: exists ? 409 : 404 },
        );
      }
      return Response.json({ appointment: updated });
    }

    const appointment = await repos.appointments.findOne({ _id: id, status: "scheduled" });
    if (!appointment) {
      const exists = await repos.appointments.exists({ _id: id });
      return Response.json(
        {
          error: exists ? "Only scheduled visits can be rescheduled." : "Appointment not found",
        },
        { status: exists ? 409 : 404 },
      );
    }
    if (appointment.date === date && appointment.time === time) {
      return Response.json({ appointment, message: "Appointment is already at that time" });
    }
    const availability = await getAvailability(appointment.providerId, date!, {
      excludeAppointmentId: String(appointment._id),
    });
    const selectedSlot = availability[date!]?.timeSlots.find((slot) => slot.time === time);
    if (!selectedSlot?.available) {
      return Response.json(
        { error: "That time is not available. Choose another open slot." },
        { status: 409 },
      );
    }
    const rescheduled = await repos.appointments.findOneAndUpdate(
      { _id: id, status: "scheduled" },
      { $set: { date: date!, time: time! } },
      { new: true },
    );
    if (!rescheduled) {
      return Response.json({ error: "Only scheduled visits can be rescheduled." }, { status: 409 });
    }
    return Response.json({ appointment: rescheduled });
  } catch (error) {
    logger.error({ err: error }, "Appointment update error (REST):");
    if (typeof error === "object" && error !== null && "code" in error && error.code === 11000) {
      return Response.json(
        { error: "That time slot is already booked. Please select another." },
        { status: 409 },
      );
    }
    return Response.json({ error: "Failed to update appointment" }, { status: 500 });
  }
}
