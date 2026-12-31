import { requestLogger } from "@/lib/logger";
import { auth } from "@clerk/nextjs/server";
import { NextRequest, NextResponse } from "next/server";
import connectDB from "@/lib/db";
import { tenantRepos } from "@/server/repositories";

const OBJECT_ID = /^[0-9a-fA-F]{24}$/;

/**
 * T04 point-to-source resolution: one lab row → its exact report and,
 * for born-digital PDFs, the source page/region the value was read
 * from. Unlocated rows (OCR path, or no span match) say so plainly;
 * deleted or foreign rows are the same opaque 404 so existence of
 * another user's data is never revealed.
 */
export async function GET(_request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const { requestId, log } = requestLogger(_request, { route: "/api/labs/[id]/source" });
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  try {
    await connectDB();
    const { id } = await context.params;
    if (!OBJECT_ID.test(id)) {
      return NextResponse.json({ error: "Not found", code: "SOURCE_NOT_FOUND" }, { status: 404 });
    }
    const lab = await tenantRepos(userId)
      .labs.findOne({ _id: id, userId })
      .select("reportId test canonicalName value unit flag date sourceSpan confidence")
      .lean();
    if (!lab) {
      return NextResponse.json({ error: "Not found", code: "SOURCE_NOT_FOUND" }, { status: 404 });
    }
    const report = await tenantRepos(userId)
      .reports.findOne({ _id: lab.reportId, userId })
      .select("reportDate createdAt labsVersion")
      .lean();
    if (!report) {
      return NextResponse.json({ error: "Not found", code: "SOURCE_NOT_FOUND" }, { status: 404 });
    }
    const correctionCount = await tenantRepos(userId).labCorrections.countDocuments({
      labResultId: lab._id,
      userId,
      state: { $ne: "pending" },
    });
    return NextResponse.json({
      labId: String(lab._id),
      reportId: String(report._id),
      test: lab.test,
      canonicalName: lab.canonicalName,
      value: lab.value,
      unit: lab.unit ?? null,
      flag: lab.flag,
      date: new Date(lab.date).toISOString(),
      reportDate: report.reportDate ? new Date(report.reportDate).toISOString() : null,
      located: Boolean(lab.sourceSpan),
      page: lab.sourceSpan?.page ?? null,
      quote: lab.sourceSpan?.quote ?? null,
      corrected: correctionCount > 0 || lab.confidence === "corrected",
      labsVersion: report.labsVersion ?? 0,
    });
  } catch (error) {
    log.error({ err: error }, "Lab source resolution failed");
    return NextResponse.json({ error: "Failed to resolve source", requestId }, { status: 500 });
  }
}
