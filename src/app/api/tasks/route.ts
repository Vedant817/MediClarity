import { auth } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";
import connectDB from "@/lib/db";
import { featureDisabledResponse, isFeatureEnabled } from "@/lib/features";
import {
  bucketCounts,
  deriveHealthTasks,
  serializeHealthTask,
  sortTasks,
  taskInBucket,
  type TaskBucket,
} from "@/lib/health-tasks";
import { calendarDay } from "@/lib/report-date";
import { resolveSubject, subjectMongoFilter, SubjectAccessError } from "@/lib/subject";
import { tenantRepos } from "@/server/repositories";

export const runtime = "nodejs";

const BUCKETS: TaskBucket[] = [
  "today",
  "upcoming",
  "needs-review",
  "snoozed",
  "completed",
  "dismissed",
  "all",
];

/**
 * F10 task list. Derivation runs first (idempotent), so the list
 * always reflects current sources across devices; per-kind fetch
 * truncation is disclosed in coverage rather than papered over.
 */
export async function GET(request: Request) {
  if (!isFeatureEnabled("healthTasks")) return featureDisabledResponse("healthTasks");
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const bucketParam = new URL(request.url).searchParams.get("bucket")?.trim() ?? "all";
  if (!(BUCKETS as string[]).includes(bucketParam)) {
    return NextResponse.json({ error: "Invalid bucket" }, { status: 400 });
  }
  const bucket = bucketParam as TaskBucket;

  await connectDB();
  // F01 subject scope: derivation and listing are bound to the
  // resolved subject (deny-by-default). Actions remain owner-only
  // (the actions route binds tasks to the caller), so grantee task
  // views are strictly read-only.
  let subject: Awaited<ReturnType<typeof resolveSubject>>;
  try {
    subject = await resolveSubject(userId, new URL(request.url).searchParams.get("profile"));
  } catch (error) {
    if (error instanceof SubjectAccessError) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }
    throw error;
  }
  const dataOwnerId = subject.subjectOwnerUserId;
  const now = new Date();
  const derivation = await deriveHealthTasks(userId, now, subject);
  const subjFilter = subjectMongoFilter(subject);
  const scopedFilter: Record<string, unknown> =
    Object.keys(subjFilter).length > 0
      ? { $and: [{ userId: dataOwnerId }, subjFilter] }
      : { userId: dataOwnerId };
  const all = await tenantRepos(dataOwnerId)
    .healthTasks.find(scopedFilter)
    .sort({ createdAt: -1 })
    .limit(501)
    .lean();
  const today = calendarDay(now);
  const sorted = sortTasks(all);
  const page = sorted.filter((task) => taskInBucket(task, bucket, today)).slice(0, 100);

  return NextResponse.json({
    tasks: page.map(serializeHealthTask),
    counts: bucketCounts(all, today),
    bucket,
    subject: {
      profileId: subject.subjectProfileId,
      isSelf: subject.isSelf,
      viaGrant: subject.viaGrant,
      access: subject.access,
    },
    coverage: {
      truncatedKinds: derivation.truncatedKinds,
      excludedKinds: derivation.excludedKinds,
      candidateCount: derivation.candidateCount,
      scopeNote:
        "Tasks are derived from your own records on every load. Safety items (lab-marked critical results) can be completed but never dismissed.",
    },
  });
}
