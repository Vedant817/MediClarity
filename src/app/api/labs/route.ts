import { requestLogger } from "@/lib/logger";
import { track } from "@/lib/analytics";
import { upgradeRequired } from "@/lib/paywall";
import { auth } from "@clerk/nextjs/server";
import { NextRequest, NextResponse } from "next/server";
import connectDB from "@/lib/db";
import { tenantRepos } from "@/server/repositories";
import { getEntitlements } from "@/lib/entitlements";
import { mappingProvenance } from "@/lib/loinc";
import { seriesKeyOf } from "@/lib/trend-series";
import { decodeLabsCursor, encodeLabsCursor } from "@/lib/labs-cursor";
import { resolveSubject, subjectMongoFilter, SubjectAccessError } from "@/lib/subject";

export async function GET(request: NextRequest) {
  const { requestId, log } = requestLogger(request, { route: "/api/labs" });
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
    const canonicalName = searchParams.get("test")?.trim();
    const requestedLimit = Number(searchParams.get("limit") ?? 500);
    const limit = Number.isFinite(requestedLimit)
      ? Math.min(Math.max(Math.trunc(requestedLimit), 1), 500)
      : 500;
    // T01: stable keyset pagination. Sort is a total order
    // (date desc, _id desc); the cursor pins the last row of the
    // previous page so ties never duplicate or skip rows. Clients
    // follow nextCursor until hasMore is false.
    const rawCursor = searchParams.get("cursor");
    const cursor = rawCursor ? decodeLabsCursor(rawCursor) : null;
    if (rawCursor && !cursor) {
      return NextResponse.json(
        {
          error: "Invalid pagination cursor — restart from the first page.",
          code: "INVALID_CURSOR",
        },
        { status: 400 },
      );
    }
    // F01 subject scope: server-resolved, deny-by-default. With the
    // vault flag off this is the legacy identity (parameter ignored).
    let subject: Awaited<ReturnType<typeof resolveSubject>>;
    try {
      subject = await resolveSubject(userId, searchParams.get("profile"));
    } catch (error) {
      if (error instanceof SubjectAccessError) {
        return NextResponse.json(
          { error: "Profile not found", code: "SUBJECT_NOT_FOUND", requestId },
          { status: 404 },
        );
      }
      throw error;
    }
    const subjectMeta = {
      profileId: subject.subjectProfileId,
      isSelf: subject.isSelf,
      vaultEnabled: subject.vaultEnabled,
      viaGrant: subject.viaGrant,
      access: subject.access,
    };
    // Reads bind to the SUBJECT OWNER's tenant scope (== caller unless
    // access came from an active grant, verified just above).
    const dataOwnerId = subject.subjectOwnerUserId;
    const conditions: Array<Record<string, unknown>> = [
      canonicalName ? { userId: dataOwnerId, canonicalName } : { userId: dataOwnerId },
    ];
    if (cursor) {
      const cursorDate = new Date(cursor.dateMs);
      conditions.push({
        $or: [{ date: { $lt: cursorDate } }, { date: cursorDate, _id: { $lt: cursor.id } }],
      });
    }
    const subjFilter = subjectMongoFilter(subject);
    if (Object.keys(subjFilter).length > 0) conditions.push(subjFilter);
    const query: Record<string, unknown> =
      conditions.length === 1 ? conditions[0] : { $and: conditions };
    // DB-side projection (Goal 7 perf): output mapping below is unchanged;
    // this only stops hauling unused stored fields (sourceSpan, refBands,
    // unitConflict, userId, updatedAt) from Mongo on every trends load.
    const documents = await tenantRepos(dataOwnerId)
      .labs.find(query)
      .select({
        reportId: 1,
        test: 1,
        canonicalName: 1,
        value: 1,
        unit: 1,
        ucumUnit: 1,
        canonicalValue: 1,
        confidence: 1,
        refMin: 1,
        refMax: 1,
        refText: 1,
        bandLabel: 1,
        flagAsPrinted: 1,
        flagDiscrepancy: 1,
        flag: 1,
        valueGrounded: 1,
        date: 1,
        createdAt: 1,
        source: 1,
        sourceLab: 1,
        sourceCountry: 1,
        loinc: 1,
        loincReview: 1,
        localCode: 1,
        codingProvenance: 1,
        original: 1,
        referenceRangeSource: 1,
        normalization: 1,
      })
      .sort({ date: -1, _id: -1 })
      .limit(limit + 1)
      .lean();
    const hasMore = documents.length > limit;
    const pageDocuments = hasMore ? documents.slice(0, limit) : documents;
    const lastRow = pageDocuments[pageDocuments.length - 1];
    const nextCursor =
      hasMore && lastRow ? encodeLabsCursor(new Date(lastRow.date), String(lastRow._id)) : null;
    const correctionCounts = await tenantRepos(dataOwnerId).labCorrections.aggregate<{
      _id: unknown;
      count: number;
    }>([
      {
        $match: {
          userId: dataOwnerId,
          state: { $ne: "pending" },
          labResultId: { $in: pageDocuments.map((d) => d._id) },
        },
      },
      { $group: { _id: "$labResultId", count: { $sum: 1 } } },
    ]);
    const countByLab = new Map(correctionCounts.map((c) => [String(c._id), c.count]));

    const labs = pageDocuments.map((lab) => ({
      id: String(lab._id),
      reportId: String(lab.reportId),
      test: lab.test,
      canonicalName: lab.canonicalName,
      value: lab.value,
      unit: lab.unit ?? null,
      ucumUnit: lab.ucumUnit ?? null,
      canonicalValue: lab.canonicalValue ?? null,
      confidence: lab.confidence ?? null,
      correctionCount: countByLab.get(String(lab._id)) ?? 0,
      refMin: lab.refMin ?? null,
      refMax: lab.refMax ?? null,
      refText: lab.refText ?? null,
      bandLabel: lab.bandLabel ?? null,
      flagAsPrinted: lab.flagAsPrinted ?? null,
      flagDiscrepancy: lab.flagDiscrepancy ?? false,
      flag: lab.flag,
      valueGrounded: lab.valueGrounded ?? null,
      date: new Date(lab.date).toISOString(),
      // T6.3: the report date and the upload date are different facts; the
      // trends page shows both when they fall on different days.
      uploadedAt: lab.createdAt ? new Date(lab.createdAt).toISOString() : null,
      source: lab.source,
      sourceLab: lab.sourceLab ?? null,
      sourceCountry: lab.sourceCountry ?? null,
      loinc: lab.loinc ?? null,
      // T4.3: the mapping that produced the code (or its absence), so a client
      // can tell a curated code from a legacy one without guessing.
      mapping: mappingProvenance(lab.normalization),
      // P4: a code without its review state invites a reader to assume it was
      // verified, so the state and the local-code provenance travel with it.
      loincReview: lab.loincReview ?? null,
      localCode: lab.localCode ?? null,
      codingProvenance: lab.codingProvenance ?? null,
      original: lab.original,
      referenceRangeSource: lab.referenceRangeSource,
      normalization: lab.normalization,
      seriesKey: seriesKeyOf({
        canonicalName: lab.canonicalName,
        test: lab.test,
        unit: lab.unit,
        ucumUnit: lab.ucumUnit,
        localCode: lab.localCode,
        loinc: lab.loinc,
      }),
    }));

    if (searchParams.get("groupBy") === "test") {
      const grouped = labs.reduce<Record<string, typeof labs>>((result, lab) => {
        (result[lab.seriesKey] ??= []).push(lab);
        return result;
      }, {});
      // groupBy describes this page only; follow nextCursor for more.
      return NextResponse.json({ labs, grouped, nextCursor, hasMore, subject: subjectMeta });
    }

    return NextResponse.json({ labs, nextCursor, hasMore, subject: subjectMeta });
  } catch (error) {
    log.error({ err: error }, "Lab results fetch failed");
    return NextResponse.json({ error: "Failed to fetch lab results", requestId }, { status: 500 });
  }
}
