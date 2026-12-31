import { auth } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";
import connectDB from "@/lib/db";
import { tenantRepos } from "@/server/repositories";
import { previewReportDeletion } from "@/lib/report-deletion";

/** D01: what deleting this report will remove (and what it keeps). */
export async function GET(_req: Request, context: { params: Promise<{ id: string }> }) {
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await context.params;
  if (!/^[0-9a-fA-F]{24}$/.test(id)) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  await connectDB();
  const report = await tenantRepos(userId)
    .reports.findOne({ _id: id, userId, deletedAt: null })
    .select("storageId fileUrl visualizations")
    .lean();
  if (!report) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return NextResponse.json({ preview: await previewReportDeletion(userId, report) });
}
