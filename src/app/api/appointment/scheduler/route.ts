import { logger } from "@/lib/logger";
import { NextRequest, NextResponse } from "next/server";
import { systemRepos, tenantRepos, type IMessage } from "@/server/repositories";
import connectDB from "@/lib/db";
import { AIMessage, HumanMessage, SystemMessage } from "@langchain/core/messages";
import { auth } from "@clerk/nextjs/server";
import { z } from "zod";
import {
  AiProviderKilledError,
  getLLM,
  invokeWithRetry,
  isAiTaskKilled,
  isTransientLLMError,
  llmContentToText,
} from "@/lib/llm";
import { AiBudgetExceededError, AiConsentWithdrawnError, consumeAiBudget } from "@/lib/ai-budget";
import { rateLimit } from "@/lib/rate-limit";
import { getAvailability, getAvailabilityWindow } from "@/lib/availability";
import { appointmentTypeIds } from "@/lib/data";
import { clinicClock, formatSlotTimeLabel, upcomingAppointmentDates } from "@/lib/appointment-slot";
import { configuredClinicTimeZone } from "@/lib/clinic-timezone.server";
import {
  boundedSchedulerMessages,
  canonicalizeSchedulerResponse,
  compactSchedulerReports,
  extractSchedulerTaggedJson,
  extractSuggestedDoctors,
  formatSlotHeading,
  formatVerifiedSlotsForPrompt,
  guardUnverifiedBookingClaim,
  matchProviderFromText,
  capProviderOpenings,
  replaceRelativeSchedulerDates,
  resolveRelativeBookingDate,
} from "@/lib/scheduler-context";
import { classifyRecordChat, EMERGENCY_REPLY } from "@/lib/record-chat";
import { featureDisabledResponse, isFeatureEnabled } from "@/lib/features";

export const runtime = "nodejs";
const disclaimer = "For information only, not medical advice.";
const bookingProposalSchema = z.object({
  providerId: z.string().min(1),
  providerName: z.string().min(1),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  time: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/),
  reason: z.string().trim().min(10).max(500),
  appointmentType: z.enum(appointmentTypeIds),
});
const rescheduleProposalSchema = z.object({
  appointmentId: z.string().min(1),
  providerId: z.string().min(1),
  providerName: z.string().min(1),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  time: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/),
});

export async function POST(req: NextRequest) {
  if (!isFeatureEnabled("appointments")) return featureDisabledResponse("appointments");
  const { userId } = await auth();

  if (!userId) {
    return NextResponse.json({ error: "User not authenticated" }, { status: 401 });
  }
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object") {
    return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
  }
  const { messages, conversationId } = body as { messages?: unknown; conversationId?: unknown };
  if (!Array.isArray(messages)) {
    return NextResponse.json({ error: "Messages must be an array" }, { status: 400 });
  }
  // Never accept client-supplied `system` role messages (CodeQL #18: prompt injection).
  const safeMessages: IMessage[] = [];
  for (const msg of messages) {
    if (
      !msg ||
      typeof msg !== "object" ||
      (msg as { role?: unknown }).role === "system" ||
      ((msg as { role?: unknown }).role !== "user" &&
        (msg as { role?: unknown }).role !== "assistant") ||
      typeof (msg as { content?: unknown }).content !== "string"
    ) {
      continue;
    }
    if ((msg as { content: string }).content.length > 4_000) {
      return NextResponse.json({ error: "Message exceeds maximum length" }, { status: 400 });
    }
    safeMessages.push(msg as IMessage);
  }
  if (safeMessages.length === 0) {
    return NextResponse.json({ error: "At least one valid message is required" }, { status: 400 });
  }

  // N11: deterministic emergency intercept BEFORE rate limit, DB, or LLM.
  const latestIncoming = safeMessages.at(-1);
  if (
    latestIncoming?.role === "user" &&
    classifyRecordChat(latestIncoming.content).kind === "emergency"
  ) {
    return new Response(EMERGENCY_REPLY, {
      headers: { "Content-Type": "text/plain; charset=utf-8" },
    });
  }

  const limit = rateLimit(`scheduler:${userId}`, { capacity: 30, refillPerMinute: 30 });
  if (!limit.ok) {
    return NextResponse.json(
      { error: "Too many messages. Please wait a moment and try again.", code: "RATE_LIMITED" },
      { status: 429, headers: { "Retry-After": String(limit.retryAfterSeconds) } },
    );
  }

  let conversation;
  let historyMessages: IMessage[];
  let pendingUserMessages: IMessage[] = [];
  let recentReports;
  let pastAppointments;
  let scheduledAppointments;
  let availableProviders;
  let clock;
  let currentDate;
  let providersWithOpenings;
  let openAvailability;
  let formattedSlots;
  let rescheduleTargets;
  try {
    await connectDB();

    const repos = tenantRepos(userId);
    if (conversationId !== undefined && conversationId !== null && conversationId !== "") {
      if (typeof conversationId !== "string" || !/^[a-f0-9]{24}$/i.test(conversationId)) {
        return NextResponse.json({ error: "Conversation not found" }, { status: 404 });
      }
      conversation = await repos.conversations.findOne({
        _id: conversationId,
        kind: "appointment",
      });
      if (!conversation) {
        return NextResponse.json({ error: "Conversation not found" }, { status: 404 });
      }
    } else {
      conversation = await repos.conversations.create({
        kind: "appointment",
        messages: [],
      });
    }

    // Only skip the already-persisted prefix; never drop repeated final confirmations
    // like "Yes", "Tomorrow", or "10:00". Once stored messages hit the 200-item
    // $slice cap, existingCount stays at 200 while client history keeps growing —
    // only append the latest incoming user turn in that case to avoid re-appending history.
    const existingCount = conversation.messages.length;
    const now = new Date();
    if (safeMessages.length > existingCount && existingCount < 200) {
      pendingUserMessages = safeMessages.slice(existingCount).map((msg) => ({
        role: msg.role,
        content: msg.content,
        timestamp: now,
      }));
    } else if (latestIncoming?.role === "user") {
      const lastStored = conversation.messages.at(-1);
      if (
        !lastStored ||
        lastStored.role !== "user" ||
        lastStored.content !== latestIncoming.content
      ) {
        pendingUserMessages = [
          {
            role: latestIncoming.role,
            content: latestIncoming.content,
            timestamp: now,
          },
        ];
      }
    }
    historyMessages = [...conversation.messages, ...pendingUserMessages];

    const recentReportDocuments = await repos.reports
      .find({})
      .select({ summary: 1, reportDate: 1, sourceLab: 1, createdAt: 1 })
      .sort({ createdAt: -1 })
      .limit(3)
      .lean();
    recentReports = compactSchedulerReports(recentReportDocuments);
    pastAppointments = await repos.appointments
      .find({})
      .select({ providerId: 1, date: 1, time: 1, reason: 1, status: 1 })
      .sort({ date: -1 })
      .limit(20)
      .lean();
    scheduledAppointments = await repos.appointments
      .find({ status: "scheduled" })
      .select({ providerId: 1, date: 1, time: 1, reason: 1, status: 1 })
      .sort({ date: 1, time: 1 })
      .limit(20)
      .lean();
    availableProviders = await systemRepos.providers
      .find({ acceptingNewPatients: true })
      .select({ _id: 0, id: 1, name: 1, specialty: 1, hospital: 1, languages: 1 })
      .sort({ name: 1 })
      .limit(50)
      .lean<
        Array<{
          id: string;
          name: string;
          specialty: string;
          hospital?: string;
          languages?: string[];
        }>
      >();

    clock = clinicClock(new Date(), configuredClinicTimeZone());
    const upcomingDates = upcomingAppointmentDates(14, new Date(), clock.timeZone);
    currentDate = clock.date;
    const providerAvailability = await Promise.all(
      availableProviders.map(async (provider) => {
        const days = await getAvailabilityWindow(provider.id, upcomingDates);
        const slots = Object.entries(days).flatMap(([date, availability]) =>
          availability.timeSlots
            .filter((slot) => slot.available)
            .map((slot) => ({ date, time: slot.time })),
        );
        return { providerId: provider.id, slots };
      }),
    );
    providersWithOpenings = availableProviders.filter((provider) =>
      providerAvailability.some(
        (entry) => entry.providerId === provider.id && entry.slots.length > 0,
      ),
    );
    openAvailability = providerAvailability.filter((entry) => entry.slots.length > 0);
    formattedSlots = formatVerifiedSlotsForPrompt(openAvailability, providersWithOpenings);
    rescheduleTargets = scheduledAppointments.map((appointment) => ({
      appointmentId: String(appointment._id),
      providerId: appointment.providerId,
      date: appointment.date,
      time: appointment.time,
      reason: appointment.reason,
      status: appointment.status,
    }));
  } catch (error) {
    logger.error({ err: error }, "Error preparing AI scheduler context:");
    return NextResponse.json(
      { error: "Scheduling assistant is temporarily unavailable" },
      { status: 503 },
    );
  }

  const systemInstruction = `You are a highly intelligent medical appointment scheduling assistant for MediClarity.
        Your primary goal is to help users schedule or reschedule appointments with the most suitable doctors based on their needs, medical history, and preferences.

        **User's Medical Context:**
        - **Recent Reports:** ${JSON.stringify(recentReports)}
        - **Past Appointments:** ${JSON.stringify(pastAppointments)}
        - **Scheduled visits the user may reschedule:** ${JSON.stringify(rescheduleTargets)}
        - **Available Providers:** ${JSON.stringify(providersWithOpenings)}
        - **Allowed Appointment Types:** ${JSON.stringify(appointmentTypeIds)}
        - **Clinic clock (authoritative):** now ${clock.date} ${clock.time} (${clock.timeZone}). Today is ${clock.date}. Tomorrow is ${clock.tomorrow}.
        - **Verified Available Slots (future only, next 14 days):**
${formattedSlots || "None"}

        **Your Task Flow:**
        1.  **Analyze the User's Request:** Carefully read the user's message to understand their current issue, symptoms, or desired appointment type.
        2.  **Synthesize Medical Context:** Cross-reference the user's request with their medical context to identify relevant history, conditions, and previous providers.
        3.  **Suggest Doctors:** Suggest only doctors present in "Available Providers" who have at least one verified slot. Never invent, rename, or alter an id, name, specialty, date, or time. If none qualify, say no configured provider is currently available.
        3a. **List Only Free Slots:** The slot list contains ONLY free future times. Never offer a time that has already passed on ${clock.date}. When asked for availability, copy the grouped list (date heading, then one "- HH:MM" bullet per time). Never write multiple slots on one line.
        4.  **Doctor suggestions (machine only):** After the conversational text, on its own line write SUGGESTED_DOCTORS followed by a JSON array of {id, name, specialty, justification}. Never print that JSON, a markdown fence, or the word json in the visible reply.
        5.  **Handle User Preferences:** If the user selects a doctor, proceed with scheduling. If they want a different doctor, accommodate their request.
        6.  **Relative dates:** "today" means ${clock.date}. "tomorrow" means ${clock.tomorrow}. Never substitute today when the user said tomorrow.
        7.  **Proposal Confirmation:** Once a time is chosen, ask whether the proposed details are correct. This does not book anything.
        8.  **Booking Ready:** When the user confirms a NEW booking, write BOOKING_READY followed by one JSON object containing providerId, providerName, date, time, reason, and appointmentType. The providerId must exist in Available Providers, the exact date/time pair must exist in Verified Available Slots, and appointmentType must be copied from Allowed Appointment Types. Say only: "Your appointment details are ready. Select Schedule Appointment below to complete the booking." Never say or imply that an appointment is confirmed, booked, scheduled, or reserved, and never promise a reminder; only the authenticated server action can do those things.
        8a. **Booking Field Rules:** In both prose and JSON, use only an absolute YYYY-MM-DD date copied from the matrix. Never use relative words such as "today" or "tomorrow" in the JSON. time must be HH:MM 24-hour copied from the matrix (e.g. "10:00", never "10AM"); reason must be at least 10 characters describing the visit; appointmentType must be exactly one id from Allowed Appointment Types (e.g. "check-up", never "checkup").
        8b. **Machine Format:** BOOKING_READY must be followed immediately by a raw JSON object. Do not wrap the JSON in markdown or a code fence, and do not show it to the user.
        9.  **Reschedule:** If the user wants to move an existing scheduled visit, copy appointmentId from "Scheduled visits the user may reschedule". The new date/time must be in Verified Available Slots for that provider. Write RESCHEDULE_READY followed by {appointmentId, providerId, providerName, date, time}. Say only: "Your reschedule details are ready. Select Reschedule Appointment below to complete the change." Never claim the visit has already been moved. If the requested slot is not in the verified list, say it is already booked or unavailable and ask for another listed time.

        **Interaction Style:**
        - Be empathetic, professional, and conversational.
        - Keep your responses concise and easy to understand.
        - Visible replies are prose and markdown lists only — never JSON.
        - You coordinate appointments; you do not diagnose, prescribe, or recommend changing treatment.
        - If urgent warning signs are described, advise contacting local emergency services.
        - End health-related guidance with: "For information only, not medical advice."
        
        **Conversation History:**
        Remember the entire conversation history to provide contextually relevant responses and maintain continuity.
        `;

  try {
    if (isAiTaskKilled("scheduler")) throw new AiProviderKilledError("scheduler");
    await consumeAiBudget(userId, 1);
    const model = getLLM("scheduler");

    const recentConversationMessages = boundedSchedulerMessages(historyMessages);
    const langchainMessages = [
      new SystemMessage(systemInstruction),
      ...recentConversationMessages
        .filter((msg) => msg.role === "user" || msg.role === "assistant")
        .map((msg) => {
          if (msg.role === "assistant") return new AIMessage(msg.content);
          return new HumanMessage(msg.content);
        }),
    ];

    // Resolve the model response before committing HTTP headers. This lets
    // transient 429/5xx/network failures retry safely instead of breaking
    // the browser's response stream halfway through a booking turn.
    const response = await invokeWithRetry(() => model.invoke(langchainMessages));
    let fullResponse = llmContentToText(response.content).trim();
    if (!fullResponse) throw new Error("AI provider returned an empty scheduler response");

    const lastUserText = historyMessages
      .filter((message: IMessage) => message.role === "user")
      .slice(-4)
      .map((message: IMessage) => message.content)
      .join("\n");
    let bookingCandidate = extractSchedulerTaggedJson<unknown>(fullResponse, "BOOKING_READY");
    let rescheduleCandidate = extractSchedulerTaggedJson<unknown>(fullResponse, "RESCHEDULE_READY");
    if (
      !bookingCandidate &&
      /appointment details are ready|complete the booking/i.test(fullResponse)
    ) {
      const corrected = await invokeWithRetry(() =>
        model.invoke([
          ...langchainMessages,
          new AIMessage(fullResponse),
          new SystemMessage(
            "FORMAT CORRECTION: Your previous answer said the booking details were ready but omitted a parseable BOOKING_READY payload. Return the same concise user-facing sentence followed immediately by BOOKING_READY and one raw JSON object with providerId, providerName, date, time, reason, and appointmentType. Use only the verified provider and slot data above. Do not use markdown fences and do not claim the appointment is booked.",
          ),
        ]),
      );
      const correctedText = llmContentToText(corrected.content).trim();
      const correctedCandidate = extractSchedulerTaggedJson<unknown>(
        correctedText,
        "BOOKING_READY",
      );
      if (correctedCandidate) {
        fullResponse = correctedText;
        bookingCandidate = correctedCandidate;
      }
    }
    if (
      !rescheduleCandidate &&
      /reschedule details are ready|select reschedule/i.test(fullResponse)
    ) {
      const corrected = await invokeWithRetry(() =>
        model.invoke([
          ...langchainMessages,
          new AIMessage(fullResponse),
          new SystemMessage(
            "FORMAT CORRECTION: Your previous answer said reschedule details were ready but omitted a parseable RESCHEDULE_READY payload. Return the same concise user-facing sentence followed immediately by RESCHEDULE_READY and one raw JSON object with appointmentId, providerId, providerName, date, and time. The new slot must be in the verified list. Do not use markdown fences and do not claim the visit was moved.",
          ),
        ]),
      );
      const correctedText = llmContentToText(corrected.content).trim();
      const correctedCandidate = extractSchedulerTaggedJson<unknown>(
        correctedText,
        "RESCHEDULE_READY",
      );
      if (correctedCandidate) {
        fullResponse = correctedText;
        rescheduleCandidate = correctedCandidate;
      }
    }

    const suggestedDoctors = extractSuggestedDoctors(fullResponse).filter((doctor) =>
      providersWithOpenings.some(
        (provider) =>
          provider.id === doctor.id &&
          provider.name === doctor.name &&
          provider.specialty === doctor.specialty,
      ),
    );

    const slotIsOpen = (
      providerId: string,
      date: string,
      time: string,
      excludeAppointmentId?: string,
    ) =>
      openAvailability.some(
        (entry) =>
          entry.providerId === providerId &&
          entry.slots.some((slot) => slot.date === date && slot.time === time),
      ) ||
      Boolean(
        excludeAppointmentId &&
        scheduledAppointments.some(
          (appointment) =>
            String(appointment._id) === excludeAppointmentId &&
            appointment.providerId === providerId &&
            appointment.date === date &&
            appointment.time === time,
        ),
      );

    let validatedBooking: z.infer<typeof bookingProposalSchema> | undefined;
    let validatedReschedule: z.infer<typeof rescheduleProposalSchema> | undefined;
    let prose = replaceRelativeSchedulerDates(fullResponse, currentDate);

    const parsedReschedule = rescheduleProposalSchema.safeParse(rescheduleCandidate);
    if (rescheduleCandidate && parsedReschedule.success) {
      const proposal = {
        ...parsedReschedule.data,
        date: resolveRelativeBookingDate(lastUserText, parsedReschedule.data.date, currentDate),
      };
      const existing =
        scheduledAppointments.find(
          (appointment) => String(appointment._id) === proposal.appointmentId,
        ) ??
        scheduledAppointments.find(
          (appointment) =>
            appointment.providerId === proposal.providerId && appointment.date === proposal.date,
        );
      const provider =
        providersWithOpenings.find(
          (entry) => entry.id === proposal.providerId && entry.name === proposal.providerName,
        ) ??
        availableProviders.find((entry) => entry.id === proposal.providerId) ??
        availableProviders.find((entry) => entry.id === existing?.providerId);
      const appointmentId = existing ? String(existing._id) : proposal.appointmentId;
      const providerId = provider?.id ?? proposal.providerId;
      if (
        existing &&
        provider &&
        slotIsOpen(providerId, proposal.date, proposal.time, appointmentId)
      ) {
        const live = await getAvailability(providerId, proposal.date, {
          excludeAppointmentId: appointmentId,
        });
        const open = live[proposal.date]?.timeSlots.some(
          (slot) => slot.time === proposal.time && slot.available,
        );
        if (
          open ||
          (existing.providerId === providerId &&
            existing.date === proposal.date &&
            existing.time === proposal.time)
        ) {
          validatedReschedule = {
            ...proposal,
            appointmentId,
            providerId,
            providerName: provider.name,
          };
          prose = `Reschedule ${provider.name} to ${formatSlotHeading(proposal.date)} at ${formatSlotTimeLabel(proposal.time)}. Select Reschedule Appointment below to complete the change.`;
        } else {
          prose = `That time is already booked or ${provider.name} does not have a ${formatSlotTimeLabel(proposal.time)} opening on ${formatSlotHeading(proposal.date)}. Your appointment has not been moved.`;
        }
      } else {
        prose =
          "I could not match that visit to a free slot. Your appointment has not been moved; please name the date and a listed time.";
      }
    } else if (rescheduleCandidate) {
      prose =
        "I could not validate the reschedule details. Your appointment has not been moved; please confirm the visit, date, and time again.";
    } else {
      const parsedBooking = bookingProposalSchema.safeParse(bookingCandidate);
      if (bookingCandidate && parsedBooking.success) {
        const proposal = {
          ...parsedBooking.data,
          date: resolveRelativeBookingDate(lastUserText, parsedBooking.data.date, currentDate),
        };
        const provider = providersWithOpenings.find(
          (entry) => entry.id === proposal.providerId && entry.name === proposal.providerName,
        );
        if (provider && slotIsOpen(proposal.providerId, proposal.date, proposal.time)) {
          validatedBooking = proposal;
          prose =
            "Your appointment details are ready. Select Schedule Appointment below to complete the booking.";
        } else {
          prose =
            "I could not validate that provider and time as an available booking. Your appointment has not been booked; please choose another listed slot.";
        }
      } else if (bookingCandidate) {
        prose =
          "I could not validate all required booking details. Your appointment has not been booked; please confirm the provider, date, time, visit type, and reason again.";
      } else {
        prose = guardUnverifiedBookingClaim(fullResponse);
        prose = replaceRelativeSchedulerDates(prose, currentDate);
      }
    }

    const latestUserText =
      [...historyMessages].reverse().find((message: IMessage) => message.role === "user")
        ?.content ?? "";
    const selectedProvider = matchProviderFromText(latestUserText, providersWithOpenings);
    const slotSource = selectedProvider
      ? openAvailability.filter((entry) => entry.providerId === selectedProvider.id)
      : suggestedDoctors.length === 1
        ? openAvailability.filter((entry) => entry.providerId === suggestedDoctors[0].id)
        : [];
    const slotsForUi =
      validatedBooking || validatedReschedule ? [] : capProviderOpenings(slotSource);

    fullResponse = canonicalizeSchedulerResponse({
      prose,
      doctors: suggestedDoctors,
      slots: slotsForUi,
      booking: validatedBooking,
      reschedule: validatedReschedule,
    });
    if (!fullResponse.includes(disclaimer)) fullResponse += `\n\n${disclaimer}`;

    const assistantTimestamp = new Date();
    const updateDoc: Record<string, unknown> = {
      $push: {
        messages: {
          $each: [
            ...pendingUserMessages,
            {
              role: "assistant",
              content: fullResponse,
              timestamp: assistantTimestamp,
            },
          ],
          $slice: -200,
        },
      },
      $set: { updatedAt: assistantTimestamp },
    };
    if (validatedBooking || validatedReschedule) {
      updateDoc.$unset = { consumedProposal: 1 };
    }
    await tenantRepos(userId).conversations.updateOne({ _id: conversation._id, userId }, updateDoc);

    return new Response(fullResponse, {
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "X-Conversation-ID": conversation._id.toString(),
      },
    });
  } catch (error) {
    if (error instanceof AiConsentWithdrawnError) {
      return NextResponse.json(
        { error: "AI processing is turned off in your privacy settings.", code: error.code },
        { status: 403 },
      );
    }
    if (error instanceof AiBudgetExceededError) {
      return NextResponse.json(
        { error: "You have reached this month's AI limit.", code: error.code },
        { status: 429 },
      );
    }
    if (error instanceof AiProviderKilledError) {
      return NextResponse.json(
        { error: "The scheduling assistant is temporarily unavailable.", code: error.code },
        { status: 503 },
      );
    }
    logger.error({ err: error }, "Error in AI scheduler:");
    const transient = isTransientLLMError(error);
    return NextResponse.json(
      {
        error: transient
          ? "The scheduling assistant is temporarily busy. Please retry in a moment."
          : "Failed to generate response",
      },
      { status: transient ? 503 : 500 },
    );
  }
}
