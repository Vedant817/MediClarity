import { auth } from "@clerk/nextjs/server";
import { z } from "zod";
import connectDB from "@/lib/db";
import { serverEnv } from "@/lib/env";
import {
  addMonthsClamped,
  bundleById,
  istDay,
  RETEST_BUNDLES,
  RETEST_INTERVALS,
} from "@/lib/retest-schedule";
import { tenantRepos } from "@/server/repositories";

const reminderSchema = z.object({
  bundleId: z.string().min(1),
  intervalMonths: z.number().int(),
  enabled: z.boolean().optional(),
});

export async function GET() {
  const { userId } = await auth();
  if (!userId) return Response.json({ error: "Unauthorized" }, { status: 401 });
  await connectDB();
  const reminders = await tenantRepos(userId)
    .reminders.find({ userId })
    .select({
      bundleId: 1,
      analytes: 1,
      intervalMonths: 1,
      enabled: 1,
      lastSentFor: 1,
      analyteState: 1,
    })
    .lean();
  const withDates = await Promise.all(
    reminders.map(async (reminder) => {
      // N01: per-analyte anchors — each analyte's clock runs from its
      // own newest report (or manual completion), never the bundle max.
      const analyteState = (reminder.analyteState ?? {}) as Record<
        string,
        { sentFor?: string; anchorOverride?: string; snoozedUntil?: string }
      >;
      const analytesDetail = await Promise.all(
        (reminder.analytes ?? []).map(async (analyte: string) => {
          const newest = await tenantRepos(userId)
            .labs.findOne({ userId, canonicalName: analyte })
            .sort({ date: -1 })
            .select({ date: 1 })
            .lean();
          const newestDay = newest?.date ? istDay(new Date(newest.date)) : null;
          const state = analyteState[analyte] ?? {};
          const anchorDay = [newestDay, state.anchorOverride].filter(Boolean).sort().at(-1) ?? null;
          const nextDueDay = anchorDay
            ? addMonthsClamped(anchorDay, reminder.intervalMonths)
            : null;
          return {
            analyte,
            lastReportDay: newestDay,
            nextDueDay,
            due: Boolean(
              nextDueDay &&
              nextDueDay <= istDay(new Date()) &&
              state.sentFor !== nextDueDay &&
              !(state.snoozedUntil && istDay(new Date()) < state.snoozedUntil),
            ),
            snoozedUntil: state.snoozedUntil ?? null,
          };
        }),
      );
      const lastReportDay =
        analytesDetail
          .map((a) => a.lastReportDay)
          .filter(Boolean)
          .sort()
          .at(-1) ?? null;
      const nextDueDay =
        analytesDetail
          .map((a) => a.nextDueDay)
          .filter(Boolean)
          .sort()
          .at(0) ?? null;
      return {
        id: String(reminder._id),
        bundleId: reminder.bundleId,
        intervalMonths: reminder.intervalMonths,
        enabled: reminder.enabled,
        lastSentFor: reminder.lastSentFor ?? null,
        lastReportDay,
        nextDueDay,
        analytesDetail,
      };
    }),
  );
  // Previews for bundles with no reminder doc yet (wave-1 strong QA W21):
  // the newest matching lab date lets the UI say "turn on to start from
  // your <date> report" instead of claiming no matching report exists.
  const remindedBundles = new Set(reminders.map((reminder) => reminder.bundleId));
  const previews = (
    await Promise.all(
      RETEST_BUNDLES.filter((bundle) => !remindedBundles.has(bundle.id)).map(async (bundle) => {
        const newest = await tenantRepos(userId)
          .labs.findOne({
            userId,
            canonicalName: { $in: bundle.analytes ?? [] },
          })
          .sort({ date: -1 })
          .select({ date: 1 })
          .lean();
        return newest?.date
          ? { bundleId: bundle.id, lastReportDay: istDay(new Date(newest.date)) }
          : null;
      }),
    )
  ).filter((preview): preview is { bundleId: string; lastReportDay: string } => preview !== null);

  return Response.json({
    reminders: withDates,
    previews,
    bundles: RETEST_BUNDLES.map((bundle) => ({ id: bundle.id, label: bundle.label })),
    intervals: [...RETEST_INTERVALS],
    emailEnabled: Boolean(
      serverEnv.RESEND_API_KEY && serverEnv.EMAIL_FROM && serverEnv.REMINDER_SECRET,
    ),
  });
}

export async function POST(request: Request) {
  const { userId } = await auth();
  if (!userId) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const parsed = reminderSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "Invalid reminder" }, { status: 400 });
  const bundle = bundleById(parsed.data.bundleId);
  if (!bundle || !(RETEST_INTERVALS as readonly number[]).includes(parsed.data.intervalMonths)) {
    return Response.json({ error: "Invalid reminder" }, { status: 400 });
  }
  await connectDB();
  const reminder = await tenantRepos(userId).reminders.findOneAndUpdate(
    { userId, bundleId: bundle.id },
    {
      $set: {
        analytes: bundle.analytes,
        intervalMonths: parsed.data.intervalMonths,
        enabled: parsed.data.enabled ?? true,
      },
    },
    { upsert: true, new: true, setDefaultsOnInsert: true },
  );
  return Response.json({
    reminder: {
      id: String(reminder._id),
      bundleId: reminder.bundleId,
      intervalMonths: reminder.intervalMonths,
      enabled: reminder.enabled,
    },
  });
}
