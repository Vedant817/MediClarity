import { logger } from "@/lib/logger";
import { NextResponse } from "next/server";
import connectDB from "@/lib/db";
import {
  ENCRYPTED_PHI_FIELDS,
  encryptPhiUpdate,
  getEnvelopeCrypto,
  isFieldEncryptionEnabled,
  tenantRepos,
} from "@/server/repositories";
import { auth } from "@clerk/nextjs/server";
import { toPlainExcerpt } from "@/lib/summary-excerpt";
import { getEntitlements } from "@/lib/entitlements";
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
    const listFilter =
      Object.keys(subjFilter).length > 0
        ? { $and: [{ userId: dataOwnerId, deletedAt: null }, subjFilter] }
        : { userId: dataOwnerId, deletedAt: null };
    const repos = tenantRepos(dataOwnerId);
    // Perf (reports path): the list needs only the persisted
    // summaryExcerpt (~220 chars, written at ingest/import), never
    // the full summary — previously every summary was read from
    // Mongo and stripped server-side just to derive the excerpt.
    // The viewer's `plan` rides along from one entitlements lookup
    // (15s prod cache) so the reports page no longer makes a second
    // /api/user-data call (9-query fan-out) just to read `plan`.
    const [found, entitlements] = await Promise.all([
      repos.reports
        .find(listFilter)
        .select({
          fileUrl: 1,
          profileId: 1,
          summaryExcerpt: 1,
          summaryDegraded: 1,
          summaryDegradationReason: 1,
          patientMismatch: 1,
          sensitivityFlags: 1,
          createdAt: 1,
          updatedAt: 1,
          reportDate: 1,
        })
        .sort({ createdAt: -1 })
        .lean(),
      getEntitlements(userId),
    ]);
    // Legacy rows written before summaryExcerpt existed: derive the
    // excerpt from `summary`, but only for those ids and only over a
    // bounded prefix (8K chars is ample headroom for a 220-char
    // excerpt and caps the regex CPU an unbounded summary could
    // otherwise spend on every list load).
    const legacyIds = found
      .filter((row) => typeof row.summaryExcerpt !== "string")
      .map((row) => row._id);
    const legacyExcerpts = new Map<string, string>();
    if (legacyIds.length > 0) {
      const legacyRows = await repos.reports
        .find({ _id: { $in: legacyIds }, deletedAt: null })
        .select({ summary: 1 })
        .lean();
      for (const row of legacyRows) {
        legacyExcerpts.set(
          String(row._id),
          toPlainExcerpt(typeof row.summary === "string" ? row.summary.slice(0, 8192) : ""),
        );
      }
      // One-time self-heal: persist the derived excerpt (envelope-
      // encrypted exactly like `summary`) so later loads take the
      // excerpt-only fast path. Best-effort — a failed backfill
      // leaves the row legacy and the derived excerpt still served.
      // (Read-repair precedent: report-quota reconciles on read.)
      const reportPhiFields =
        ENCRYPTED_PHI_FIELDS.find((spec) => spec.collection === "reports")?.fields ?? [];
      const encrypt = isFieldEncryptionEnabled();
      await Promise.all(
        legacyRows.map(async (row) => {
          const excerpt = legacyExcerpts.get(String(row._id));
          if (!excerpt) return;
          try {
            const update = encrypt
              ? await encryptPhiUpdate(
                  getEnvelopeCrypto(),
                  dataOwnerId,
                  "reports",
                  String(row._id),
                  { $set: { summaryExcerpt: excerpt } },
                  reportPhiFields,
                )
              : { $set: { summaryExcerpt: excerpt } };
            await repos.reports.updateOne({ _id: row._id }, update as never);
          } catch {
            /* best-effort backfill; derived excerpt already served */
          }
        }),
      );
    }
    const reports = found.map(({ summaryExcerpt, fileUrl, ...rest }) => ({
      ...rest,
      fileUrl:
        fileUrl ||
        `/api/reports/${String(rest._id)}/file${subject.vaultEnabled && subject.subjectProfileId && !subject.isSelf ? `?profile=${subject.subjectProfileId}` : ""}`,
      summaryExcerpt:
        typeof summaryExcerpt === "string"
          ? summaryExcerpt
          : (legacyExcerpts.get(String(rest._id)) ?? ""),
    }));
    return NextResponse.json({
      reports,
      plan: entitlements.plan,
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
