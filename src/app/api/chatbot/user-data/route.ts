import { logger } from "@/lib/logger";
import { NextResponse } from "next/server";
import connectDB from "@/lib/db";
import { tenantRepos } from "@/server/repositories";
import { auth } from "@clerk/nextjs/server";
import { featureDisabledResponse, isFeatureEnabled } from "@/lib/features";

export async function GET(req: Request) {
  if (!isFeatureEnabled("recordChat")) return featureDisabledResponse("recordChat");
  const { userId } = await auth();

  if (!userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    await connectDB();
    const report = await tenantRepos(userId)
      .reports.findOne({ userId })
      .select({ summary: 1, ocr: 1, updatedAt: 1 })
      .sort({ reportDate: -1, createdAt: -1 })
      .lean();

    if (!report) {
      return NextResponse.json({ error: "No report found" }, { status: 404 });
    }

    // Chat init/resync re-requests this on every mount and reconnect;
    // the body is the latest report's full summary+OCR. A weak validator
    // lets clients reuse their cached copy with a 304 instead of
    // re-downloading hundreds of KB on slow networks.
    const etag = `W/"${String(report._id)}-${new Date(report.updatedAt).getTime()}"`;
    if (req.headers.get("if-none-match") === etag) {
      return new NextResponse(null, { status: 304, headers: { ETag: etag } });
    }

    return NextResponse.json(
      {
        summary: report.summary,
        ocr: report.ocr,
      },
      { headers: { ETag: etag } },
    );
  } catch (error) {
    logger.error({ err: error }, "Error fetching user report:");
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
  }
}
