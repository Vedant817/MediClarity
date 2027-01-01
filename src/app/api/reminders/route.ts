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
import { resolveSubject, subjectMongoFilter, SubjectAccessError } from "@/lib/subject";
import { tenantRepos } from "@/server/repositories";

const reminderSchema = z.object({
  bundleId: z.string().min(1),
  intervalMonths: z.number().int(),
  enabled: z.boolean().optional(),
  profileId: z.string().trim().max(64).optional(),
});

export async function GET(request?: Request) {
  const { userId } = await auth();
  if (!userId) return Response.json({ error: "Unauthorized" }, { status: 401 });
  await connectDB();
  // F01 subject scope (deny-by-default): reminders list and their
  // per-analyte anchors bind to the resolved subject's reports.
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
  const dataOwnerId = subject.subjectOwnerUserId;
  const subjFilter = subjectMongoFilter(subject);
  const scoped = Object.keys(subjFilter).length > 0;
  const repos = tenantRepos(dataOwnerId);
  const reminders = await repos.reminders
    .find(scoped ? { $and: [{ userId: dataOwnerId }, subjFilter] } : { userId: dataOwnerId })
    .select({
      bundleId: 1,
      profileId: 1,
      analytes: 1,
      intervalMonths: 1,
      enabled: 1,
      lastSentFor: 1,
      analyteState: 1,
    })
    .lean();
  // Perf (F-SU-168): newest lab date per analyte used to be one
  // findOne per analyte per reminder (parallel, but up to ~25 round
  // trips). One aggregate now resolves every needed analyte at once
  // ($max date grouped by canonicalName, served by the
  // {userId, canonicalName, date} index); previews reuse the same map.
  const remindedBundles = new Set(reminders.map((reminder) => reminder.bundleId));
  const previewBundles = RETEST_BUNDLES.filter((bundle) => !remindedBundles.has(bundle.id));
  const neededAnalytes = [
    ...new Set([
      ...reminders.flatMap((reminder) => reminder.analytes ?? []),
      ...previewBundles.flatMap((bundle) => bundle.analytes ?? []),
    ]),
  ];
  const newestByAnalyte = new Map<string, Date>();
  if (neededAnalytes.length > 0) {
    const newestRows = await repos.labs.aggregate<{ _id: string; newest: Date }>([
      {
        $match: scoped
          ? { $and: [{ canonicalName: { $in: neededAnalytes } }, subjFilter] }
          : { canonicalName: { $in: neededAnalytes } },
      },
      { $group: { _id: "$canonicalName", newest: { $max: "$date" } } },
    ]);
    for (const row of newestRows) newestByAnalyte.set(row._id, row.newest);
  }
  const newestDayFor = (analyte: string) => {
    const newest = newestByAnalyte.get(analyte);
    return newest ? istDay(new Date(newest)) : null;
  };

  const withDates = reminders.map((reminder) => {
    // N01: per-analyte anchors — each analyte's clock runs from its
    // own newest report (or manual completion), never the bundle max.
    const analyteState = (reminder.analyteState ?? {}) as Record<
      string,
      { sentFor?: string; anchorOverride?: string; snoozedUntil?: string }
    >;
    const analytesDetail = (reminder.analytes ?? []).map((analyte: string) => {
      const newestDay = newestDayFor(analyte);
      const state = analyteState[analyte] ?? {};
      const anchorDay = [newestDay, state.anchorOverride].filter(Boolean).sort().at(-1) ?? null;
      const nextDueDay = anchorDay ? addMonthsClamped(anchorDay, reminder.intervalMonths) : null;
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
    });
    const lastReportDay =
      analytesDetail
        .map((a: { lastReportDay: string | null }) => a.lastReportDay)
        .filter(Boolean)
        .sort()
        .at(-1) ?? null;
    const nextDueDay =
      analytesDetail
        .map((a: { nextDueDay: string | null }) => a.nextDueDay)
        .filter(Boolean)
        .sort()
        .at(0) ?? null;
    return {
      id: String(reminder._id),
      profileId: reminder.profileId ? String(reminder.profileId) : null,
      bundleId: reminder.bundleId,
      intervalMonths: reminder.intervalMonths,
      enabled: reminder.enabled,
      lastSentFor: reminder.lastSentFor ?? null,
      lastReportDay,
      nextDueDay,
      analytesDetail,
    };
  });
  // Previews for bundles with no reminder doc yet (wave-1 strong QA W21):
  // the newest matching lab date lets the UI say "turn on to start from
  // your <date> report" instead of claiming no matching report exists.
  // Resolved from the same batched newest-per-analyte map above.
  const previews = previewBundles
    .map((bundle) => {
      const days = (bundle.analytes ?? []).map(newestDayFor).filter(Boolean).sort();
      const lastReportDay = days.at(-1);
      return lastReportDay ? { bundleId: bundle.id, lastReportDay } : null;
    })
    .filter((preview): preview is { bundleId: string; lastReportDay: string } => preview !== null);

  return Response.json({
    reminders: withDates,
    previews,
    subject: {
      profileId: subject.subjectProfileId,
      isSelf: subject.isSelf,
      viaGrant: subject.viaGrant,
      access: subject.access,
    },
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
  // F01: creating/updating a reminder is a write — grantees denied.
  let subject: Awaited<ReturnType<typeof resolveSubject>>;
  try {
    subject = await resolveSubject(userId, parsed.data.profileId ?? null, { forWrite: true });
  } catch (error) {
    if (error instanceof SubjectAccessError) {
      return Response.json({ error: "Not found" }, { status: 404 });
    }
    throw error;
  }
  const storageProfileId =
    subject.vaultEnabled && !subject.isSelf ? subject.subjectProfileId : null;
  const reminder = await tenantRepos(subject.subjectOwnerUserId).reminders.findOneAndUpdate(
    { userId: subject.subjectOwnerUserId, bundleId: bundle.id, profileId: storageProfileId },
    {
      $set: {
        analytes: bundle.analytes,
        intervalMonths: parsed.data.intervalMonths,
        enabled: parsed.data.enabled ?? true,
        profileId: storageProfileId,
      },
    },
    { upsert: true, new: true, setDefaultsOnInsert: true },
  );
  return Response.json({
    reminder: {
      id: String(reminder._id),
      profileId: reminder.profileId ? String(reminder.profileId) : null,
      bundleId: reminder.bundleId,
      intervalMonths: reminder.intervalMonths,
      enabled: reminder.enabled,
    },
  });
}
