import { logger } from "@/lib/logger";
import { NextResponse } from "next/server";
import connectDB from "@/lib/db";
import { tenantRepos } from "@/server/repositories";
import { auth } from "@clerk/nextjs/server";
import { selectCriticalLabs } from "@/lib/critical-banner";
import { fenceAndDeleteReport, previewReportDeletion } from "@/lib/report-deletion";
import { appendAuditEvent } from "@/lib/audit-log";
import { profileMatchesSubject, resolveSubject, SubjectAccessError } from "@/lib/subject";
import { z } from "zod";

export async function GET(req: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const { userId } = await auth();

    if (!userId) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const params = await context.params;
    if (!/^[0-9a-fA-F]{24}$/.test(params.id)) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }
    await connectDB();
    // F01 subject scope (deny-by-default): ?profile= resolves
    // server-side; grantees read under an active grant only. With
    // the vault off this is the legacy identity. Subject mismatch
    // is indistinguishable from not-found.
    let subject: Awaited<ReturnType<typeof resolveSubject>>;
    try {
      subject = await resolveSubject(userId, new URL(req.url).searchParams.get("profile"));
    } catch (error) {
      if (error instanceof SubjectAccessError) {
        return NextResponse.json({ error: "Not found" }, { status: 404 });
      }
      throw error;
    }
    const dataOwnerId = subject.subjectOwnerUserId;
    const repos = tenantRepos(dataOwnerId);
    // Projected reads (Goal 7 perf): the reports page is the only consumer
    // and uses a fixed field subset; shipping full docs (normalization
    // internals, LOINC review state, visualizations, storage ids) on every
    // report open was pure payload waste. Field list mirrors the page's
    // Lab/Report types plus range-display/critical-banner helper needs.
    const report = await repos.reports
      .findOne({ _id: params.id, userId: dataOwnerId, deletedAt: null })
      .select({
        fileUrl: 1,
        profileId: 1,
        summary: 1,
        summaryDegraded: 1,
        summaryDegradationReason: 1,
        labsVersion: 1,
        summaryLabsVersion: 1,
        patientMismatch: 1,
        sensitivityFlags: 1,
        createdAt: 1,
      })
      .lean();

    if (!report || !profileMatchesSubject(report.profileId ?? null, subject)) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }

    // Correction counts depend only on the report id (known above),
    // so the aggregate joins the same round as labs + education
    // instead of trailing as a sequential tail wave (10WH).
    const [labs, education, correctionCounts] = await Promise.all([
      repos.labs
        .find({ reportId: report._id, userId: dataOwnerId })
        .select({
          test: 1,
          canonicalName: 1,
          value: 1,
          unit: 1,
          ucumUnit: 1,
          loinc: 1,
          localCode: 1,
          canonicalValue: 1,
          refMin: 1,
          refMax: 1,
          refText: 1,
          referenceRangeSource: 1,
          bandLabel: 1,
          flagAsPrinted: 1,
          flagDiscrepancy: 1,
          flag: 1,
          valueGrounded: 1,
          confidence: 1,
          unitConflict: 1,
          sourceSpan: 1,
          date: 1,
          source: 1,
          sourceLab: 1,
          labMarkedCritical: 1,
          original: 1,
          normalization: 1,
        })
        .sort({ date: -1, canonicalName: 1 })
        .lean(),
      repos.educationCards
        .find({ reportId: report._id, userId: dataOwnerId })
        .sort({ createdAt: 1 })
        .lean(),
      repos.labCorrections.aggregate<{ _id: unknown; count: number }>([
        { $match: { reportId: report._id, userId: dataOwnerId, state: { $ne: "pending" } } },
        { $group: { _id: "$labResultId", count: { $sum: 1 } } },
      ]),
    ]);
    const countByLab = new Map(correctionCounts.map((c) => [String(c._id), c.count]));
    const labsWithCounts = labs.map((lab) => ({
      ...lab,
      correctionCount: countByLab.get(String(lab._id)) ?? 0,
    }));
    // Critical-banner selection runs SERVER-side (ADR-0028 addendum):
    // the client banner component renders these items only, so the
    // classifier chain (analyte table + zod) stays out of the reports
    // client bundle (~26KB gz measured in chunk 5829).
    const criticalLabs = selectCriticalLabs(labsWithCounts).map(({ lab, directive, level }) => ({
      _id: lab._id != null ? String(lab._id) : null,
      directive,
      level,
    }));
    return NextResponse.json({
      report: {
        ...report,
        // C02: true when the stored summary predates the latest correction.
        summaryStale: (report.summaryLabsVersion ?? 0) !== (report.labsVersion ?? 0),
        fileUrl:
          report.fileUrl ||
          `/api/reports/${String(report._id)}/file${subject.vaultEnabled && subject.subjectProfileId && !subject.isSelf ? `?profile=${subject.subjectProfileId}` : ""}`,
        labs: labsWithCounts,
        education,
        criticalLabs,
      },
    });
  } catch (err) {
    logger.error({ err });
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
  }
}

/**
 * D01 single-report deletion. Requires the explicit confirmation body
 * {"confirm":"DELETE"} (same convention as account deletion). The
 * report is fenced first (deletedAt + share revocation), generated
 * records cascade, the stored object is destroyed, and the report
 * doc goes last — a retry resumes cleanup on the fenced report.
 * Confirmed medicines and manual records are kept.
 */
const deleteReportSchema = z.object({ confirm: z.literal("DELETE") }).strict();

export async function DELETE(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const { userId } = await auth();
    if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    const parsed = deleteReportSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json(
        { error: 'Confirmation required: send {"confirm":"DELETE"}', code: "CONFIRM_REQUIRED" },
        { status: 400 },
      );
    }
    const { id } = await context.params;
    if (!/^[0-9a-fA-F]{24}$/.test(id)) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }
    await connectDB();
    // F01: deletion is a write — grantees (read grants) are denied
    // here even with an active grant, and with the vault on the
    // report must belong to the resolved subject.
    let deleteSubject: Awaited<ReturnType<typeof resolveSubject>>;
    try {
      deleteSubject = await resolveSubject(
        userId,
        new URL(request.url).searchParams.get("profile"),
        { forWrite: true },
      );
    } catch (error) {
      if (error instanceof SubjectAccessError) {
        return NextResponse.json({ error: "Not found" }, { status: 404 });
      }
      throw error;
    }
    const report = await tenantRepos(userId)
      .reports.findOne({ _id: id, userId })
      .select("storageId storageResourceType fileUrl visualizations deletedAt profileId")
      .lean();
    if (!report || !profileMatchesSubject(report.profileId ?? null, deleteSubject)) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }

    const preview = report.deletedAt ? null : await previewReportDeletion(userId, report);
    const { failures } = await fenceAndDeleteReport(userId, report);
    if (failures.length > 0) {
      return NextResponse.json(
        {
          error:
            "This report is hidden and deletion is incomplete — retrying finishes the cleanup.",
          code: "CLEANUP_INCOMPLETE",
          failures,
        },
        { status: 207 },
      );
    }
    await appendAuditEvent({
      scope: userId,
      actorId: userId,
      action: "report_delete",
      resourceType: "report",
      resourceId: id,
      metadata: preview
        ? {
            labs: preview.labs,
            corrections: preview.corrections,
            activeSharesRevoked: preview.activeShares,
            pendingMentionsRemoved: preview.pendingMentions,
            confirmedMedicinesKept: preview.confirmedMedicinesKept,
          }
        : {},
    }).catch(() => undefined);
    return NextResponse.json({ deleted: true });
  } catch (err) {
    logger.error({ err });
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
  }
}
