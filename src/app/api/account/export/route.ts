import { auth } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";
import connectDB from "@/lib/db";
import { collectUserExport, decodeExportCursor } from "@/lib/data-export";
import { rateLimit } from "@/lib/rate-limit";
import { tenantRepos } from "@/server/repositories";

export const runtime = "nodejs";

/**
 * DPDP access/export: the caller's full data as a JSON download.
 * Pass ?summary=1 for lightweight record counts (no full bundle transfer
 * and no misleading data_exported audit entry).
 */
export async function GET(request: Request) {
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const summaryOnly = new URL(request.url).searchParams.get("summary") === "1";
  if (summaryOnly) {
    await connectDB();
    const repos = tenantRepos(userId);
    const [reports, labResults, medications, appointments, conversations] = await Promise.all([
      repos.reports.countDocuments({ userId }),
      repos.labs.countDocuments({ userId }),
      repos.medications.countDocuments({ userId }),
      repos.appointments.countDocuments({ patientId: userId }),
      repos.conversations.countDocuments({ userId }),
    ]);
    return NextResponse.json(
      {
        summaryOnly: true,
        reports,
        labResults,
        medications,
        appointments,
        conversations,
        truncated: reports > 1000,
      },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  }
  const limit = rateLimit(`export:${userId}`, { capacity: 5, refillPerMinute: 5 });
  if (!limit.ok) {
    return NextResponse.json(
      { error: "Too many export requests. Please wait a moment.", code: "RATE_LIMITED" },
      { status: 429, headers: { "Retry-After": String(limit.retryAfterSeconds) } },
    );
  }
  // D04: ?cursor=<nextCursor> resumes the reports section (and its
  // labs) where the previous bundle stopped.
  const rawCursor = new URL(request.url).searchParams.get("cursor");
  const reportCursor = rawCursor ? decodeExportCursor(rawCursor) : null;
  if (rawCursor && !reportCursor) {
    return NextResponse.json(
      { error: "Invalid export cursor — restart from the first page.", code: "INVALID_CURSOR" },
      { status: 400 },
    );
  }
  const bundle = await collectUserExport(userId, { reportCursor });
  return NextResponse.json(bundle, {
    headers: {
      "Content-Disposition": `attachment; filename="mediclarity-export.json"`,
      "Cache-Control": "private, no-store",
    },
  });
}
