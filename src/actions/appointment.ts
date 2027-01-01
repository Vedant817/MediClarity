/* eslint-disable @typescript-eslint/no-explicit-any */
"use server";
import { logger } from "@/lib/logger";
import { z } from "zod";
import connectDB from "@/lib/db";
import { revalidatePath } from "next/cache";
import { tenantRepos } from "@/server/repositories";
import {
  isCanonicalAppointmentDate,
  isCanonicalAppointmentTime,
  normalizeAppointmentTime,
} from "@/lib/appointment-slot";
import { auth } from "@clerk/nextjs/server";
import { getAvailability } from "@/lib/availability";
import { PATIENT_SETTABLE_STATUSES } from "@/lib/appointments";
import { appointmentTypeIds } from "@/lib/data";
import { resolveSubject, subjectMongoFilter, SubjectAccessError } from "@/lib/subject";

const appointmentSchema = z.object({
  providerId: z.string(),
  appointmentType: z.enum(appointmentTypeIds),
  date: z.string().refine(isCanonicalAppointmentDate, "Date must be a valid YYYY-MM-DD date"),
  time: z
    .string()
    .transform(normalizeAppointmentTime)
    .refine(isCanonicalAppointmentTime, "Time must be one of the available appointment slots"),
  reason: z.string().min(10),
  preVisitRequirements: z.array(z.string()).optional(),
});

export async function createAppointment(prevState: any, formData: FormData) {
  try {
    const { userId } = await auth();
    if (!userId) return { error: "User not authenticated" };

    await connectDB();

    const rawData = Object.fromEntries(formData.entries());

    let preVisitRequirements: string[] = [];
    if (formData.getAll("preVisitRequirements").length > 0) {
      preVisitRequirements = formData.getAll("preVisitRequirements") as string[];
    }

    const dataToValidate = {
      ...rawData,
      preVisitRequirements,
    };

    const validatedData = appointmentSchema.parse(dataToValidate);

    // F01: optional subject profile from the form, write-resolved
    // server-side (grantees denied). Absent = own self profile.
    let subject: Awaited<ReturnType<typeof resolveSubject>>;
    try {
      const requestedProfileId = typeof rawData.profileId === "string" ? rawData.profileId : null;
      subject = await resolveSubject(userId, requestedProfileId, { forWrite: true });
    } catch (error) {
      if (error instanceof SubjectAccessError) return { error: "Profile not found" };
      throw error;
    }

    const availability = await getAvailability(validatedData.providerId, validatedData.date);
    const selectedSlot = availability[validatedData.date]?.timeSlots.find(
      (slot) => slot.time === validatedData.time,
    );
    if (!selectedSlot?.available) {
      return { error: "This time slot is no longer available. Please select another." };
    }

    await tenantRepos(subject.subjectOwnerUserId).appointments.create({
      ...validatedData,
      patientId: subject.subjectOwnerUserId,
      profileId: subject.vaultEnabled ? subject.subjectProfileId : null,
      status: "scheduled",
    });

    revalidatePath("/dashboard/appointments");
    return { success: true };
  } catch (error) {
    logger.error({ err: error }, "Appointment creation error:");
    if (error instanceof z.ZodError) {
      return { error: error.issues.map((issue) => issue.message).join(", ") };
    }
    if (typeof error === "object" && error !== null && "code" in error && error.code === 11000) {
      return { error: "This time slot is no longer available. Please select another." };
    }
    return { error: "Failed to create appointment" };
  }
}

export async function cancelAppointment(appointmentId: string) {
  return updateAppointmentStatus(appointmentId, "cancelled");
}

/**
 * Record what happened with a visit: attended, cancelled, or unattended.
 * Only a currently-scheduled visit can transition; terminal visits are
 * immutable. Cancelling or marking unattended releases the provider slot
 * (the uniqueness index only covers scheduled visits).
 */
export async function updateAppointmentStatus(appointmentId: string, status: string) {
  try {
    const parsed = z.enum(PATIENT_SETTABLE_STATUSES).safeParse(status);
    if (!parsed.success) {
      return { error: "Invalid appointment status. Use attended, cancelled, or unattended." };
    }

    const { userId } = await auth();
    if (!userId) return { error: "User not authenticated" };

    await connectDB();

    // Atomic conditional update: only a currently-scheduled visit moves.
    // Scoped validators run on the $set paths only, so legacy documents
    // missing unrelated fields still transition cleanly. Concurrent
    // double-submits resolve to a single winner; losers see no match.
    const repos = tenantRepos(userId);
    const appointment = await repos.appointments.findOneAndUpdate(
      { _id: appointmentId, status: "scheduled" },
      { $set: { status: parsed.data } },
      { new: true },
    );
    if (!appointment) {
      const exists = await repos.appointments.exists({ _id: appointmentId });
      return {
        error: exists
          ? "Only scheduled visits can be updated. This visit already has an outcome."
          : "Appointment not found",
      };
    }

    revalidatePath("/dashboard/appointments");
    const labels: Record<string, string> = {
      attended: "marked as attended",
      cancelled: "cancelled",
      unattended: "marked as unattended",
    };
    return {
      success: true,
      message: `Appointment ${labels[parsed.data] ?? "updated"} successfully`,
    };
  } catch (error) {
    logger.error({ err: error }, "Appointment status update error:");
    return { error: "Failed to update appointment" };
  }
}

export async function rescheduleAppointment(appointmentId: string, date: string, time: string) {
  try {
    const { userId } = await auth();
    if (!userId) return { error: "User not authenticated" };

    const parsed = z
      .object({
        appointmentId: z.string().min(1),
        date: z.string().refine(isCanonicalAppointmentDate, "Date must be a valid YYYY-MM-DD date"),
        time: z
          .string()
          .transform(normalizeAppointmentTime)
          .refine(
            isCanonicalAppointmentTime,
            "Time must be one of the available appointment slots",
          ),
      })
      .safeParse({ appointmentId, date, time });
    if (!parsed.success) {
      return { error: parsed.error.issues.map((issue) => issue.message).join(", ") };
    }

    await connectDB();
    const repos = tenantRepos(userId);
    const appointment = await repos.appointments.findOne({
      _id: parsed.data.appointmentId,
      status: "scheduled",
    });
    if (!appointment) {
      const exists = await repos.appointments.exists({
        _id: parsed.data.appointmentId,
      });
      return {
        error: exists ? "Only scheduled visits can be rescheduled." : "Appointment not found",
      };
    }

    if (appointment.date === parsed.data.date && appointment.time === parsed.data.time) {
      return { success: true, message: "Appointment is already at that time" };
    }

    const availability = await getAvailability(appointment.providerId, parsed.data.date, {
      excludeAppointmentId: String(appointment._id),
    });
    const selectedSlot = availability[parsed.data.date]?.timeSlots.find(
      (slot) => slot.time === parsed.data.time,
    );
    if (!selectedSlot?.available) {
      return { error: "That time is not available. Choose another open slot." };
    }

    appointment.date = parsed.data.date;
    appointment.time = parsed.data.time;
    await appointment.save();

    revalidatePath("/dashboard/appointments");
    return {
      success: true,
      message: `Appointment rescheduled to ${parsed.data.date} at ${parsed.data.time}`,
    };
  } catch (error) {
    logger.error({ err: error }, "Appointment reschedule error:");
    if (typeof error === "object" && error !== null && "code" in error && error.code === 11000) {
      return { error: "That time slot is already booked. Please select another." };
    }
    return { error: "Failed to reschedule appointment" };
  }
}

export async function getAppointments(profileId?: string) {
  try {
    const { userId } = await auth();
    if (!userId) return [];

    await connectDB();
    // F01 subject scope (deny-by-default; foreign profiles read as empty).
    let subject: Awaited<ReturnType<typeof resolveSubject>>;
    try {
      subject = await resolveSubject(userId, profileId ?? null);
    } catch (error) {
      if (error instanceof SubjectAccessError) return [];
      throw error;
    }
    const subjFilter = subjectMongoFilter(subject);
    const appointments = await tenantRepos(subject.subjectOwnerUserId)
      .appointments.find(
        Object.keys(subjFilter).length > 0
          ? { $and: [{ patientId: subject.subjectOwnerUserId }, subjFilter] }
          : {},
      )
      .lean();
    return JSON.parse(JSON.stringify(appointments));
  } catch (error) {
    logger.error({ err: error }, "Error fetching appointments:");
    return [];
  }
}
