import { logger } from "@/lib/logger";
import { NextResponse } from "next/server";
import connectDB from "@/lib/db";
import { tenantRepos } from "@/server/repositories";
import { auth } from "@clerk/nextjs/server";
import { toPlainExcerpt } from "@/lib/summary-excerpt";

export async function POST() {
  try {
    const { userId } = await auth();

    if (!userId) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    await connectDB();
    const found = await tenantRepos(userId)
      .reports.find({ userId, deletedAt: null })
      .select({
        fileUrl: 1,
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
      fileUrl: fileUrl || `/api/reports/${String(rest._id)}/file`,
      summaryExcerpt: toPlainExcerpt(summary),
    }));
    return NextResponse.json({ reports });
  } catch (err) {
    logger.error({ err });
    return NextResponse.json({ error: "Failed to fetch reports" }, { status: 500 });
  }
}
