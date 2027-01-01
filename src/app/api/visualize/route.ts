import { logger } from "@/lib/logger";
import { NextResponse } from "next/server";
import { z } from "zod";
import { auth } from "@clerk/nextjs/server";
import mongoose from "mongoose";
import connectDB from "@/lib/db";
import { tenantRepos } from "@/server/repositories";
import { getEntitlements } from "@/lib/entitlements";
import { serverEnv } from "@/lib/env";
import { rateLimit } from "@/lib/rate-limit";
import {
  extractEvidenceItems,
  resolveEvidenceSelection,
  type EvidenceSide,
} from "@/lib/anatomy/evidence-selection.ts";
import { suggestOrgans } from "@/lib/anatomy/organ-keywords.ts";
import { profileMatchesSubject, resolveSubject, SubjectAccessError } from "@/lib/subject";
import { VISUALIZATION_COPY } from "@/lib/anatomy/types.ts";
import { getOrganModel } from "@/lib/anatomy/registry.ts";
import { writeAuditLog } from "@/lib/share";

export const runtime = "nodejs";

// This only enables a browser file picker. The server never reads private GLBs.
function localReview(request: Request) {
  if (serverEnv.NODE_ENV !== "development" || !serverEnv.FEATURE_LOCAL_ATLAS_REVIEW) return false;
  const host = request.headers.get("host");
  const url = new URL(request.url);
  return !!host && url.host === host && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
}

const requestSchema = z.object({
  reportId: z.string().trim().min(1).max(64),
  profileId: z.string().trim().max(64).optional(),
});

function mapSide(side: EvidenceSide): "left" | "right" | "central" | "unknown" {
  if (side === "left" || side === "right") return side;
  if (side === "bilateral") return "central";
  return "unknown";
}

/** Re-evaluate current labs and source text on each view. Old cached
 * suggestions can predate a correction or contain an inferred location. */
export async function POST(req: Request) {
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const limit = rateLimit(`visualize:${userId}`, { capacity: 20, refillPerMinute: 20 });
  if (!limit.ok) {
    return NextResponse.json(
      { error: "Too many requests. Please wait a moment and try again.", code: "RATE_LIMITED" },
      { status: 429, headers: { "Retry-After": String(limit.retryAfterSeconds) } },
    );
  }
  if (!(await getEntitlements(userId)).trends) {
    return NextResponse.json(
      { error: "3D explanations require Pro", upgradeUrl: "/pricing" },
      { status: 402 },
    );
  }

  try {
    const parsed = requestSchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success || !mongoose.Types.ObjectId.isValid(parsed.data.reportId)) {
      return NextResponse.json({ error: "A valid reportId is required" }, { status: 400 });
    }

    await connectDB();
    // F01+A01: subject-scoped evidence selection — the report must
    // belong to the resolved subject, and each suggestion is gated
    // by sentence-level evidence (negation/past/family/side rules)
    // before any sub-region may be selected.
    let subject: Awaited<ReturnType<typeof resolveSubject>>;
    try {
      subject = await resolveSubject(
        userId,
        parsed.data.profileId ?? new URL(req.url).searchParams.get("profile"),
      );
    } catch (error) {
      if (error instanceof SubjectAccessError) {
        return NextResponse.json({ error: "Report not found" }, { status: 404 });
      }
      throw error;
    }
    const dataOwnerId = subject.subjectOwnerUserId;
    const dataRepos = tenantRepos(dataOwnerId);
    const report = await dataRepos.reports
      .findOne({ _id: parsed.data.reportId, userId: dataOwnerId })
      .select({ ocr: 1, profileId: 1, reportDate: 1 })
      .lean();
    if (!report || !profileMatchesSubject(report.profileId ?? null, subject)) {
      return NextResponse.json({ error: "Report not found" }, { status: 404 });
    }

    const labs = await dataRepos.labs
      .find({ reportId: report._id, userId: dataOwnerId })
      .select({ canonicalName: 1, test: 1, flag: 1 })
      .lean();
    const allowReview = localReview(req);
    const evidenceItems = extractEvidenceItems(report.ocr ?? "", {
      subjectProfileId: subject.subjectProfileId,
      date: report.reportDate ? new Date(report.reportDate).toISOString() : null,
    });
    const suggestions = suggestOrgans(
      labs,
      report.ocr ?? "",
      serverEnv.FEATURE_ANATOMY_GUIDANCE,
    ).map((suggestion) => {
      const selection = resolveEvidenceSelection(suggestion.organId, evidenceItems);
      // Guidance kill-switch (F-SU-185): with FEATURE_ANATOMY_GUIDANCE
      // off, suggestOrgans already nulls subRegions; evidence
      // selection must not resurrect them.
      const guidanceOn = serverEnv.FEATURE_ANATOMY_GUIDANCE;
      const effectiveMode = guidanceOn ? selection.mode : "organ";
      const effectiveOrganId =
        effectiveMode === "subregion" && selection.organId ? selection.organId : suggestion.organId;
      const meshAllowed = getOrganModel(effectiveOrganId).meshStatus === "local" || allowReview;
      const base =
        effectiveMode === "subregion"
          ? {
              ...suggestion,
              organId: effectiveOrganId,
              subRegion: meshAllowed ? selection.subRegion : null,
              laterality: mapSide(selection.side),
            }
          : {
              ...suggestion,
              subRegion: null,
              laterality:
                selection.side !== "unknown" ? mapSide(selection.side) : suggestion.laterality,
            };
      return { ...base, selectionMode: effectiveMode, selectionReasons: selection.reasons };
    });
    const usedLlm = false;

    // Audit must never break visualization: failure is logged, not thrown.
    try {
      await writeAuditLog({
        actorId: userId,
        action: "visualize",
        resourceId: String(report._id),
        resourceType: "report",
        ip: req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? null,
        userAgent: req.headers.get("user-agent"),
        metadata: {
          organs: suggestions.map((suggestion) => suggestion.organId),
          usedLlm,
        },
      });
    } catch (error) {
      logger.error(
        { err: error instanceof Error ? error.message : error },
        "Visualize audit failed",
      );
    }

    return NextResponse.json({
      visualizations: suggestions,
      ...(allowReview ? { allowReview: true } : {}),
      cached: false,
      usedLlm,
      disclaimer: VISUALIZATION_COPY.disclaimer,
    });
  } catch (error) {
    logger.error({ err: error }, "Visualization request failed");
    return NextResponse.json({ error: "Visualization failed" }, { status: 500 });
  }
}
