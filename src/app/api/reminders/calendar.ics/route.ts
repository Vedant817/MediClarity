import { auth } from "@clerk/nextjs/server";
import connectDB from "@/lib/db";
import { tenantRepos } from "@/server/repositories";
import { addMonthsClamped, istDay } from "@/lib/retest-schedule";

export const runtime = "nodejs";

/**
 * N02 calendar export: one all-day event per analyte's next due day
 * (per-analyte anchors, snooze-aware). Download-only; the file never
 * leaves the user's device by itself.
 */
export async function GET() {
  const { userId } = await auth();
  if (!userId) return Response.json({ error: "Unauthorized" }, { status: 401 });
  await connectDB();
  const reminders = await tenantRepos(userId)
    .reminders.find({ userId, enabled: true })
    .select("analytes intervalMonths analyteState")
    .lean();
  const today = istDay(new Date());
  const lines: string[] = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//MediClarity//Retest Reminders//EN",
  ];
  const escapeText = (value: string) =>
    value.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\n/g, "\\n");
  for (const reminder of reminders) {
    const analyteState = (reminder.analyteState ?? {}) as Record<
      string,
      { sentFor?: string; anchorOverride?: string; snoozedUntil?: string }
    >;
    for (const analyte of reminder.analytes ?? []) {
      const newest = await tenantRepos(userId)
        .labs.findOne({ userId, canonicalName: analyte })
        .sort({ date: -1 })
        .select("date")
        .lean();
      const newestDay = newest?.date ? istDay(new Date(newest.date)) : null;
      const anchorDay =
        [newestDay, analyteState[analyte]?.anchorOverride].filter(Boolean).sort().at(-1) ?? null;
      if (!anchorDay) continue;
      let dueDay = addMonthsClamped(anchorDay, reminder.intervalMonths);
      const snoozedUntil = analyteState[analyte]?.snoozedUntil;
      if (snoozedUntil && dueDay < snoozedUntil) dueDay = snoozedUntil;
      if (analyteState[analyte]?.sentFor === dueDay) continue;
      if (dueDay < today) dueDay = today;
      const stamp = dueDay.replaceAll("-", "");
      lines.push(
        "BEGIN:VEVENT",
        `UID:${String(reminder._id)}-${analyte.replace(/[^A-Za-z0-9]/g, "")}@mediclarity`,
        `DTSTAMP:${new Date().toISOString().replace(/[-:]/g, "").slice(0, 15)}Z`,
        `DTSTART;VALUE=DATE:${stamp}`,
        `SUMMARY:${escapeText(`Lab retest due: ${analyte}`)}`,
        "END:VEVENT",
      );
    }
  }
  lines.push("END:VCALENDAR");
  return new Response(lines.join("\r\n") + "\r\n", {
    headers: {
      "Content-Type": "text/calendar; charset=utf-8",
      "Content-Disposition": 'attachment; filename="mediclarity-retests.ics"',
    },
  });
}
