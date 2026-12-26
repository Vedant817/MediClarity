import { logger } from "@/lib/logger";
import { NextResponse } from "next/server";
import connectDB from "@/lib/db";
import { tenantRepos } from "@/server/repositories";
import { auth } from "@clerk/nextjs/server";
import { featureDisabledResponse, isFeatureEnabled } from "@/lib/features";

export async function GET() {
  if (!isFeatureEnabled("recordChat")) return featureDisabledResponse("recordChat");
  const { userId } = await auth();

  if (!userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    await connectDB();
    const report = await tenantRepos(userId)
      .reports.findOne({ userId })
      .sort({ reportDate: -1, createdAt: -1 });

    if (!report) {
      return NextResponse.json({ error: "No report found" }, { status: 404 });
    }

    return NextResponse.json({
      summary: report.summary,
      ocr: report.ocr,
    });
  } catch (error) {
    logger.error({ err: error }, "Error fetching user report:");
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
  }
}
