import { logger } from "@/lib/logger";
import { NextResponse } from "next/server";
import connectDB from "@/lib/db";
import { tenantRepos } from "@/server/repositories";
import { auth } from "@clerk/nextjs/server";
import { deriveLegacySummaryExcerpts } from "@/lib/report-excerpts";
import { getEntitlements } from "@/lib/entitlements";
import { resolveSubject, subjectMongoFilter, SubjectAccessError } from "@/lib/subject";

export async function POST(request?: Request) {
  try {
    const { userId } = await auth();

    if (!userId) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    await connectDB();
    // F01 subject scope (deny-by-default): ?profile= selects the
    // person whose reports are listed; flag off = legacy own reports.
    let subject: Awaited<ReturnType<typeof resolveSubject>>;
    try {
      subject = await resolveSubject(
        userId,
        request ? new URL(request.url).searchParams.get("profile") : null,
      );
    } catch (error) {
      if (error instanceof SubjectAccessError) {
        return NextResponse.json({ error: "Not found" }, { status: 404 });
      }
      throw error;
    }
    const dataOwnerId = subject.subjectOwnerUserId;
    const subjFilter = subjectMongoFilter(subject);
    const listFilter =
      Object.keys(subjFilter).length > 0
        ? { $and: [{ userId: dataOwnerId, deletedAt: null }, subjFilter] }
        : { userId: dataOwnerId, deletedAt: null };
    const repos = tenantRepos(dataOwnerId);
    // Perf (reports path): the list needs only the persisted
    // summaryExcerpt (~220 chars, written at ingest/import), never
    // the full summary — previously every summary was read from
    // Mongo and stripped server-side just to derive the excerpt.
    // The viewer's `plan` rides along from one entitlements lookup
    // (15s prod cache) so the reports page no longer makes a second
    // /api/user-data call (9-query fan-out) just to read `plan`.
    const [found, entitlements] = await Promise.all([
      repos.reports
        .find(listFilter)
        .select({
          fileUrl: 1,
          profileId: 1,
          summaryExcerpt: 1,
          summaryDegraded: 1,
          summaryDegradationReason: 1,
          patientMismatch: 1,
          sensitivityFlags: 1,
          createdAt: 1,
          updatedAt: 1,
          reportDate: 1,
        })
        .sort({ createdAt: -1 })
        .lean(),
      getEntitlements(userId),
    ]);
    // Legacy rows written before summaryExcerpt existed: derive
    // from a bounded summary prefix and backfill once (shared
    // helper; see report-excerpts.ts).
    const legacyIds = found
      .filter((row) => typeof row.summaryExcerpt !== "string")
      .map((row) => row._id);
    const legacyExcerpts = await deriveLegacySummaryExcerpts(dataOwnerId, legacyIds);
    const reports = found.map(({ summaryExcerpt, fileUrl, ...rest }) => ({
      ...rest,
      fileUrl:
        fileUrl ||
        `/api/reports/${String(rest._id)}/file${subject.vaultEnabled && subject.subjectProfileId && !subject.isSelf ? `?profile=${subject.subjectProfileId}` : ""}`,
      summaryExcerpt:
        typeof summaryExcerpt === "string"
          ? summaryExcerpt
          : (legacyExcerpts.get(String(rest._id)) ?? ""),
    }));
    return NextResponse.json({
      reports,
      plan: entitlements.plan,
      ...(subject.vaultEnabled
        ? {
            subject: {
              profileId: subject.subjectProfileId,
              isSelf: subject.isSelf,
              viaGrant: subject.viaGrant,
              access: subject.access,
            },
          }
        : {}),
    });
  } catch (err) {
    logger.error({ err });
    return NextResponse.json({ error: "Failed to fetch reports" }, { status: 500 });
  }
}
