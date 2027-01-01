import { auth } from "@clerk/nextjs/server";
import { z } from "zod";
import connectDB from "@/lib/db";
import { tenantRepos } from "@/server/repositories";
import { addMonthsClamped, istDay } from "@/lib/retest-schedule";
import { calendarDay } from "@/lib/report-date";
import { isFeatureEnabled } from "@/lib/features";
import { resolveSubject, subjectMongoFilter } from "@/lib/subject";

export const runtime = "nodejs";

const actionSchema = z
  .object({
    id: z.string().regex(/^[0-9a-fA-F]{24}$/),
    analyte: z.string().trim().min(1).max(120),
    action: z.enum(["complete", "snooze", "skip"]),
    /** complete: YYYY-MM-DD the test was done (default today, IST). */
    day: z.string().trim().optional(),
    /** snooze: days to defer (1–365, default 30). */
    snoozeDays: z.number().int().min(1).max(365).optional(),
  })
  .strict();

function addDays(day: string, days: number): string {
  const base = new Date(`${day}T12:00:00.000Z`);
  return new Date(base.getTime() + days * 86_400_000).toISOString().slice(0, 10);
}

/**
 * N02 scheduling controls per analyte: complete (manual retest without
 * an upload — resets that analyte's clock), snooze (defer), skip
 * (mark this occurrence handled without completing). The bundle and
 * other analytes are untouched.
 */
export async function POST(request: Request) {
  const { userId } = await auth();
  if (!userId) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const parsed = actionSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "Invalid action" }, { status: 400 });
  const { id, analyte, action } = parsed.data;
  await connectDB();
  const reminder = await tenantRepos(userId)
    .reminders.findOne({ _id: id, userId })
    .select("analytes intervalMonths analyteState profileId")
    .lean();
  if (!reminder) return Response.json({ error: "Not found" }, { status: 404 });
  if (!(reminder.analytes ?? []).includes(analyte)) {
    return Response.json(
      { error: "Unknown analyte for this reminder", code: "INVALID_ANALYTE" },
      { status: 400 },
    );
  }
  const analyteState = {
    ...((reminder.analyteState ?? {}) as Record<string, Record<string, string>>),
  };
  const state = { ...(analyteState[analyte] ?? {}) };
  const today = istDay(new Date());

  if (action === "complete") {
    const day = parsed.data.day ?? today;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || calendarDay(day) !== day) {
      return Response.json({ error: "day must be a real YYYY-MM-DD date" }, { status: 400 });
    }
    state.anchorOverride = day;
    delete state.sentFor;
    delete state.snoozedUntil;
  } else if (action === "snooze") {
    state.snoozedUntil = addDays(today, parsed.data.snoozeDays ?? 30);
  } else {
    // skip: retire the current occurrence (same sentFor semantics as a
    // delivered reminder) without moving the anchor. F01: the anchor
    // lab must belong to the reminder's own subject.
    let labProfileFilter: Record<string, unknown> = {};
    if (reminder.profileId) {
      labProfileFilter = { profileId: reminder.profileId };
    } else if (isFeatureEnabled("familyVault")) {
      const selfSubject = await resolveSubject(userId, null);
      labProfileFilter = subjectMongoFilter(selfSubject);
    }
    const newest = await tenantRepos(userId)
      .labs.findOne(
        Object.keys(labProfileFilter).length > 0
          ? { $and: [{ userId, canonicalName: analyte }, labProfileFilter] }
          : { userId, canonicalName: analyte },
      )
      .sort({ date: -1 })
      .select("date")
      .lean();
    const newestDay = newest?.date ? istDay(new Date(newest.date)) : null;
    const anchorDay = [newestDay, state.anchorOverride].filter(Boolean).sort().at(-1) ?? null;
    if (!anchorDay) {
      return Response.json(
        { error: "No report yet for this test — nothing to skip.", code: "NO_ANCHOR" },
        { status: 409 },
      );
    }
    state.sentFor = addMonthsClamped(anchorDay, reminder.intervalMonths);
    delete state.snoozedUntil;
  }
  analyteState[analyte] = state;
  await tenantRepos(userId).reminders.updateOne({ _id: id, userId }, { $set: { analyteState } });
  return Response.json({ id, analyte, analyteState: state });
}
