import { auth } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";
import connectDB from "@/lib/db";
import { isAdminUser } from "@/lib/admin";
import { appendAuditEvent } from "@/lib/audit-log";
import { systemRepos } from "@/server/repositories";
import { getUsageTotalsSince } from "@/lib/llm-usage";

export const runtime = "nodejs";

/**
 * Operator overview (Goal 7/7): aggregate counts only — job status and
 * volumes, never user content. Gated by the ADMIN_USER_IDS allowlist;
 * every view is audit-logged as admin_access (fail-closed, T11.7).
 */
export async function GET() {
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!isAdminUser(userId)) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  await connectDB();
  try {
    await appendAuditEvent({
      scope: userId,
      action: "admin_access",
      actorId: userId,
      resourceType: "admin_console",
      resourceId: "overview",
    });
  } catch {
    return NextResponse.json({ error: "Audit logging unavailable" }, { status: 503 });
  }
  const since = new Date(Date.now() - 24 * 3600 * 1000);
  const [reportsTotal, reports24h, pendingSessions, failedWebhooks24h, feedbackOpen] =
    await Promise.all([
      systemRepos.admin.countReports({}),
      systemRepos.admin.countReports({ createdAt: { $gte: since } }),
      systemRepos.admin.countUploadSessions({ expiresAt: { $gt: new Date() } }),
      systemRepos.admin.countWebhookEvents({ status: "failed", createdAt: { $gte: since } }),
      systemRepos.admin.countFeedback({}),
    ]);
  const accounts = await systemRepos.admin.estimatedAccountCount().catch(() => 0);
  const llmUsage30d = await getUsageTotalsSince(new Date(Date.now() - 30 * 86400000)).catch(
    () => null,
  );
  return NextResponse.json({
    counts: {
      reportsTotal,
      reportsLast24h: reports24h,
      pendingUploadSessions: pendingSessions,
      failedWebhooks24h,
      feedbackReports: feedbackOpen,
      accountsWithPreferences: accounts,
      llmRecordsLast30d: llmUsage30d?.records ?? null,
      llmTokensLast30d:
        llmUsage30d === null
          ? null
          : { input: llmUsage30d.inputTokens, output: llmUsage30d.outputTokens },
      llmCostUsdMicroLast30d: llmUsage30d?.costUsdMicro ?? null,
      llmUnpricedRecordsLast30d: llmUsage30d?.unpricedRecords ?? null,
    },
    checkedAt: new Date().toISOString(),
  });
}
