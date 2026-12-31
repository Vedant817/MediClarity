import { auth } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";
import connectDB from "@/lib/db";
import { tenantRepos } from "@/server/repositories";
import {
  findAnalyteByName,
  getAnalytesByCanonicalName,
  normalizeAnalyteName,
} from "@/lib/analyte-table";
import { isFeatureEnabled } from "@/lib/features";
import { searchSynonymsFor } from "@/lib/language-access";
import { decodeLabsCursor, encodeLabsCursor } from "@/lib/labs-cursor";
import { calendarDay } from "@/lib/report-date";
import { resolveSubject, subjectMongoFilter, SubjectAccessError } from "@/lib/subject";

export const runtime = "nodejs";

const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * F04 universal medical-record search (metadata scope): matches lab
 * rows by analyte identity (curated aliases included), printed test
 * text, laboratory name and date range, with verification and
 * sharing-state filters. Document body text is deliberately NOT
 * searched until its indexing/encryption review lands — results say
 * so via coverage. Owner-scoped like every record read; order and
 * cursor reuse the stable (date desc, _id desc) labs order.
 */
export async function GET(request: Request) {
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const params = new URL(request.url).searchParams;
  const q = params.get("q")?.trim() ?? "";
  const analyte = params.get("analyte")?.trim() ?? "";
  const lab = params.get("lab")?.trim() ?? "";
  const from = params.get("from")?.trim() ?? "";
  const to = params.get("to")?.trim() ?? "";
  const verifiedOnly = params.get("verifiedOnly") === "1";
  const sharedOnly = params.get("sharedOnly") === "1";
  const requestedLimit = Number(params.get("limit") ?? 50);
  const limit = Number.isFinite(requestedLimit)
    ? Math.min(Math.max(Math.trunc(requestedLimit), 1), 100)
    : 50;

  if ((from && calendarDay(from) !== from) || (to && calendarDay(to) !== to)) {
    return NextResponse.json({ error: "Invalid date filter" }, { status: 400 });
  }
  const rawCursor = params.get("cursor");
  const cursor = rawCursor ? decodeLabsCursor(rawCursor) : null;
  if (rawCursor && !cursor) {
    return NextResponse.json(
      { error: "Invalid pagination cursor — restart from the first page.", code: "INVALID_CURSOR" },
      { status: 400 },
    );
  }

  await connectDB();
  // F01 subject scope: server-resolved, deny-by-default. Reads bind
  // to the subject owner's tenant scope after verification (owner
  // or active read grant); flag off = legacy identity.
  let subject: Awaited<ReturnType<typeof resolveSubject>>;
  try {
    subject = await resolveSubject(userId, params.get("profile"));
  } catch (error) {
    if (error instanceof SubjectAccessError) {
      return NextResponse.json(
        { error: "Profile not found", code: "SUBJECT_NOT_FOUND" },
        { status: 404 },
      );
    }
    throw error;
  }
  const dataOwnerId = subject.subjectOwnerUserId;
  const repos = tenantRepos(dataOwnerId);

  const orConditions: Array<Record<string, unknown>> = [];
  if (analyte) {
    orConditions.push({ canonicalName: analyte });
  }
  if (q) {
    const hit = findAnalyteByName(q);
    if (hit) {
      const canonicalNames = getAnalytesByCanonicalName(hit.canonicalName).map(
        (a) => a.canonicalName,
      );
      orConditions.push({ canonicalName: { $in: canonicalNames } });
    }
    // F11: reviewed common/regional phrasing ("sugar", "thyroid")
    // widens retrieval to curated canonical analytes — search-only,
    // never identity assignment. Behind FEATURE_LANGUAGE_ACCESS.
    if (isFeatureEnabled("languageAccess")) {
      const synonyms = searchSynonymsFor(q);
      if (synonyms.length > 0) {
        orConditions.push({ canonicalName: { $in: synonyms } });
      }
    }
    const rx = new RegExp(escapeRegExp(normalizeAnalyteName(q)), "i");
    orConditions.push({ canonicalName: rx }, { test: rx });
  }
  const labQuery = lab || q;
  if (labQuery) {
    const matchedReports = await repos.reports
      .find({
        userId: dataOwnerId,
        deletedAt: null,
        sourceLab: new RegExp(escapeRegExp(labQuery), "i"),
      })
      .select("_id")
      .lean();
    if (matchedReports.length > 0) {
      orConditions.push({ reportId: { $in: matchedReports.map((r) => r._id) } });
    }
  }

  const baseFilter: Record<string, unknown> = { userId: dataOwnerId };
  if (orConditions.length > 0) baseFilter.$or = orConditions;
  if (from || to) {
    baseFilter.date = {
      ...(from ? { $gte: new Date(`${from}T00:00:00.000Z`) } : {}),
      ...(to ? { $lte: new Date(`${to}T23:59:59.999Z`) } : {}),
    };
  }
  if (verifiedOnly) baseFilter.valueGrounded = { $ne: false };
  if (sharedOnly) {
    const shares = await repos.shares
      .find({ ownerId: dataOwnerId, revokedAt: null, expiresAt: { $gt: new Date() } })
      .select("reportId")
      .lean();
    baseFilter.reportId = { $in: [...new Set(shares.map((s) => String(s.reportId)))] };
  }
  const subjFilter = subjectMongoFilter(subject);
  const scopedFilter: Record<string, unknown> =
    Object.keys(subjFilter).length > 0 ? { $and: [baseFilter, subjFilter] } : baseFilter;
  const filter: Record<string, unknown> = cursor
    ? {
        $and: [
          scopedFilter,
          {
            $or: [
              { date: { $lt: new Date(cursor.dateMs) } },
              { date: new Date(cursor.dateMs), _id: { $lt: cursor.id } },
            ],
          },
        ],
      }
    : scopedFilter;
  const total = await repos.labs.countDocuments(scopedFilter);

  const documents = await repos.labs
    .find(filter)
    .select(
      "reportId canonicalName test value unit flag date sourceLab valueGrounded original normalization confidence",
    )
    .sort({ date: -1, _id: -1 })
    .limit(limit + 1)
    .lean();
  const hasMore = documents.length > limit;
  const page = hasMore ? documents.slice(0, limit) : documents;
  const last = page[page.length - 1];

  return NextResponse.json({
    labs: page.map((lab) => ({
      id: String(lab._id),
      reportId: String(lab.reportId),
      test: lab.test,
      canonicalName: lab.canonicalName,
      value: lab.value,
      unit: lab.unit ?? null,
      flag: lab.flag,
      date: new Date(lab.date).toISOString(),
      sourceLab: lab.sourceLab ?? null,
      valueGrounded: lab.valueGrounded ?? null,
      confidence: lab.confidence ?? null,
      correctionCount: 0,
      original: lab.original ?? null,
      normalization: lab.normalization ?? null,
    })),
    nextCursor: hasMore && last ? encodeLabsCursor(new Date(last.date), String(last._id)) : null,
    hasMore,
    subject: {
      profileId: subject.subjectProfileId,
      isSelf: subject.isSelf,
      viaGrant: subject.viaGrant,
      access: subject.access,
    },
    coverage: {
      totalMatches: total,
      searchedScope: "lab results by test name, laboratory and date (document text not searched)",
    },
  });
}
