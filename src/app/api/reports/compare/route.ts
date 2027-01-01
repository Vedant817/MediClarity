import { requestLogger } from "@/lib/logger";
import { track } from "@/lib/analytics";
import { upgradeRequired } from "@/lib/paywall";
import { auth } from "@clerk/nextjs/server";
import { NextRequest, NextResponse } from "next/server";
import connectDB from "@/lib/db";
import { tenantRepos } from "@/server/repositories";
import { getEntitlements } from "@/lib/entitlements";
import { compareReports, type CompareRow } from "@/lib/report-compare";
import { profileMatchesSubject, resolveSubject, SubjectAccessError } from "@/lib/subject";

const OBJECT_ID = /^[0-9a-fA-F]{24}$/;

/**
 * T02/F02: compare any two of the caller's reports. Pair order is
 * resolved server-side by report date (the response states which is
 * older and whether the caller had them swapped), matching uses the
 * shared series identity, and unverified values are partitioned into
 * needsReview instead of being compared. Cross-user ids are 404.
 */
export async function GET(request: NextRequest) {
  const { requestId, log } = requestLogger(request, { route: "/api/reports/compare" });
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const entitlements = await getEntitlements(userId);
  if (!entitlements.trends) {
    void track("paywall_shown", { feature: "trends" }, { distinctId: userId });
    return upgradeRequired("trends", "Lab trends require Pro");
  }

  try {
    await connectDB();
    const { searchParams } = new URL(request.url);
    const from = searchParams.get("from") ?? "";
    const to = searchParams.get("to") ?? "";
    if (!OBJECT_ID.test(from) || !OBJECT_ID.test(to)) {
      return NextResponse.json(
        { error: "Invalid report id", code: "INVALID_IDS" },
        { status: 400 },
      );
    }
    if (from === to) {
      return NextResponse.json(
        { error: "Choose two different reports to compare.", code: "SAME_REPORT" },
        { status: 400 },
      );
    }
    // F01 subject scope: both reports must belong to the resolved
    // subject (mixed-subject pairs are rejected like missing ids).
    let subject: Awaited<ReturnType<typeof resolveSubject>>;
    try {
      subject = await resolveSubject(userId, searchParams.get("profile"));
    } catch (error) {
      if (error instanceof SubjectAccessError) {
        return NextResponse.json({ error: "Not found" }, { status: 404 });
      }
      throw error;
    }
    const dataOwnerId = subject.subjectOwnerUserId;
    // Labs for the pair fetch in the same round as the reports
    // (tenant-scoped by userId either way); the subject/ownership
    // validation below still gates the response (10WH tail-wave).
    const [reports, docs] = await Promise.all([
      tenantRepos(dataOwnerId)
        .reports.find({ _id: { $in: [from, to] }, userId: dataOwnerId })
        .select("_id reportDate createdAt profileId")
        .lean(),
      tenantRepos(dataOwnerId)
        .labs.find({ userId: dataOwnerId, reportId: { $in: [from, to] } })
        .select(
          "reportId canonicalName test value unit ucumUnit loinc localCode flag date valueGrounded sourceLab refMin refMax refText referenceRangeSource",
        )
        .sort({ date: 1, _id: 1 })
        .lean(),
    ]);
    if (
      reports.length !== 2 ||
      reports.some((r) => !profileMatchesSubject(r.profileId ?? null, subject))
    ) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }
    const orderKey = (r: (typeof reports)[number]) =>
      `${r.reportDate ? new Date(r.reportDate).toISOString() : new Date(r.createdAt).toISOString()}|${String(r._id)}`;
    const [older, newer] = [...reports].sort((a, b) => (orderKey(a) < orderKey(b) ? -1 : 1));
    const swapped = String(older._id) !== from;

    const toRow = (doc: (typeof docs)[number]): CompareRow => ({
      id: String(doc._id),
      reportId: String(doc.reportId),
      canonicalName: doc.canonicalName,
      test: doc.test,
      value: doc.value,
      unit: doc.unit ?? null,
      ucumUnit: doc.ucumUnit ?? null,
      loinc: doc.loinc ?? null,
      localCode: doc.localCode ?? null,
      flag: doc.flag ?? null,
      date: new Date(doc.date).toISOString(),
      valueGrounded: doc.valueGrounded ?? null,
      sourceLab: doc.sourceLab ?? null,
      refMin: doc.refMin ?? null,
      refMax: doc.refMax ?? null,
      refText: doc.refText ?? null,
      referenceRangeSource: doc.referenceRangeSource ?? null,
    });
    const olderRows = docs.filter((d) => String(d.reportId) === String(older._id)).map(toRow);
    const newerRows = docs.filter((d) => String(d.reportId) === String(newer._id)).map(toRow);

    return NextResponse.json({
      olderId: String(older._id),
      newerId: String(newer._id),
      swapped,
      subject: {
        profileId: subject.subjectProfileId,
        isSelf: subject.isSelf,
        viaGrant: subject.viaGrant,
        access: subject.access,
      },
      olderDate: older.reportDate ? new Date(older.reportDate).toISOString() : null,
      newerDate: newer.reportDate ? new Date(newer.reportDate).toISOString() : null,
      ...compareReports(olderRows, newerRows),
    });
  } catch (error) {
    log.error({ err: error }, "Report comparison failed");
    return NextResponse.json({ error: "Comparison failed", requestId }, { status: 500 });
  }
}
