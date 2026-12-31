import { logger } from "@/lib/logger";
import { NextResponse } from "next/server";
import connectDB from "@/lib/db";
import { tenantRepos } from "@/server/repositories";
import { auth } from "@clerk/nextjs/server";
import { toPlainExcerpt } from "@/lib/summary-excerpt";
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
    const found = await tenantRepos(dataOwnerId)
      .reports.find(
        Object.keys(subjFilter).length > 0
          ? { $and: [{ userId: dataOwnerId, deletedAt: null }, subjFilter] }
          : { userId: dataOwnerId, deletedAt: null },
      )
      .select({
        fileUrl: 1,
        profileId: 1,
        summary: 1,
        summaryDegraded: 1,
        summaryDegradationReason: 1,
        patientMismatch: 1,
        sensitivityFlags: 1,
        createdAt: 1,
        updatedAt: 1,
        reportDate: 1,
      })
      .sort({ createdAt: -1 })
      .lean();
    // List payload carries excerpts, not full summaries or lab rows
    // (measured
    // -78% bytes on a 20-report seed; summaries run ~2KB each and the
    // list card only ever showed an excerpt). Full text arrives with
    // the detail route on report open. `summary` is still selected
    // server-side to derive the excerpt, then stripped.
    const reports = found.map(({ summary, fileUrl, ...rest }) => ({
      ...rest,
      fileUrl:
        fileUrl ||
        `/api/reports/${String(rest._id)}/file${subject.vaultEnabled && subject.subjectProfileId && !subject.isSelf ? `?profile=${subject.subjectProfileId}` : ""}`,
      summaryExcerpt: toPlainExcerpt(summary),
    }));
    return NextResponse.json({
      reports,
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
