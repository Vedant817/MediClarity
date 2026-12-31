import { auth } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";
import connectDB from "@/lib/db";
import { collectUserExport, decodeExportCursor } from "@/lib/data-export";
import { rateLimit } from "@/lib/rate-limit";
import { resolveSubject, subjectMongoFilter, SubjectAccessError } from "@/lib/subject";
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
  // F01: ?profile= subjects the bundle to one person. Export is an
  // owner action (plan permission matrix: caregiver read grants do
  // NOT include export) — grantee resolution is denied outright.
  await connectDB();
  let subject: Awaited<ReturnType<typeof resolveSubject>>;
  try {
    subject = await resolveSubject(userId, new URL(request.url).searchParams.get("profile"));
  } catch (error) {
    if (error instanceof SubjectAccessError) {
      return NextResponse.json(
        { error: "Profile not found", code: "SUBJECT_NOT_FOUND" },
        { status: 404 },
      );
    }
    throw error;
  }
  if (subject.viaGrant) {
    return NextResponse.json(
      { error: "Export is available to the account holder only.", code: "EXPORT_OWNER_ONLY" },
      { status: 403 },
    );
  }
  const dataOwnerId = subject.subjectOwnerUserId;
  const subjFilter = subjectMongoFilter(subject);
  const scoped = Object.keys(subjFilter).length > 0;
  const includeAccountKinds = !subject.vaultEnabled || subject.isSelf;
  const summaryOnly = new URL(request.url).searchParams.get("summary") === "1";
  if (summaryOnly) {
    const repos = tenantRepos(dataOwnerId);
    const countFilter = (extra: Record<string, unknown>) =>
      scoped
        ? { $and: [{ userId: dataOwnerId, ...extra }, subjFilter] }
        : { userId: dataOwnerId, ...extra };
    const [reports, labResults, medications, appointments, conversations] = await Promise.all([
      repos.reports.countDocuments(countFilter({})),
      repos.labs.countDocuments(countFilter({})),
      repos.medications.countDocuments(countFilter({})),
      repos.appointments.countDocuments(
        scoped ? { $and: [{ patientId: dataOwnerId }, subjFilter] } : { patientId: dataOwnerId },
      ),
      includeAccountKinds ? repos.conversations.countDocuments({ userId: dataOwnerId }) : 0,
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
  const bundle = await collectUserExport(dataOwnerId, { reportCursor, subject });
  return NextResponse.json(bundle, {
    headers: {
      "Content-Disposition": `attachment; filename="mediclarity-export.json"`,
      "Cache-Control": "private, no-store",
    },
  });
}
