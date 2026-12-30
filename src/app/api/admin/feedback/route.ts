import { auth } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";
import connectDB from "@/lib/db";
import { isAdminUser } from "@/lib/admin";
import { appendAuditEvent } from "@/lib/audit-log";
import FeedbackReport from "@/models/feedbackReport";

export const runtime = "nodejs";

/** Operator-only feedback list (Goal 7/7). Messages are user-typed
 * support content; access is audit-logged as admin_access. */
export async function GET() {
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!isAdminUser(userId)) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  await connectDB();
  const feedback = await FeedbackReport.find({})
    .sort({ createdAt: -1 })
    .limit(50)
    .select({ category: 1, message: 1, page: 1, createdAt: 1 })
    .lean();
  await appendAuditEvent({
    scope: userId,
    action: "admin_access",
    actorId: userId,
    resourceType: "admin_console",
    resourceId: "feedback",
  }).catch(() => {});
  return NextResponse.json({ feedback });
}
