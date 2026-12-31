import { auth } from "@clerk/nextjs/server";
import { aiDisclaimer } from "@/lib/disclaimers";
import connectDB from "@/lib/db";
import { labToFhirObservation } from "@/lib/fhir";
import { buildFhirBundle } from "@/lib/interop/fhir-bundle";
import { tenantRepos } from "@/server/repositories";
import type { NormalizedLab } from "@/lib/labs";
import { appendAuditEvent } from "@/lib/audit-log";
import { profileMatchesSubject, resolveSubject, SubjectAccessError } from "@/lib/subject";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { userId } = await auth();
    if (!userId) return Response.json({ error: "Unauthorized" }, { status: 401 });
    const { id } = await params;
    if (!/^[0-9a-fA-F]{24}$/.test(id)) {
      return Response.json({ error: "Report not found" }, { status: 404 });
    }
    const format = new URL(request.url).searchParams.get("format");
    await connectDB();
    // F01/F12: FHIR export is subject-scoped like report detail
    // (deny-by-default; grantee reads under an active grant only).
    let subject: Awaited<ReturnType<typeof resolveSubject>>;
    try {
      subject = await resolveSubject(userId, new URL(request.url).searchParams.get("profile"));
    } catch (error) {
      if (error instanceof SubjectAccessError) {
        return Response.json({ error: "Report not found" }, { status: 404 });
      }
      throw error;
    }
    const dataOwnerId = subject.subjectOwnerUserId;
    const report = await tenantRepos(dataOwnerId)
      .reports.findOne({ _id: id, userId: dataOwnerId })
      .select({ _id: 1, sourceLab: 1, reportDate: 1, profileId: 1 })
      .lean();
    if (!report || !profileMatchesSubject(report.profileId ?? null, subject)) {
      return Response.json({ error: "Report not found" }, { status: 404 });
    }
    const labs = await tenantRepos(dataOwnerId)
      .labs.find({ reportId: id, userId: dataOwnerId })
      .lean<NormalizedLab[]>();
    await appendAuditEvent({
      scope: userId,
      actorId: userId,
      action: "export_fhir",
      resourceType: "report",
      resourceId: id,
      metadata: { labs: labs.length, format: format ?? "collection" },
    });
    if (format === "bundle") {
      const bundle = buildFhirBundle({
        type: "collection",
        labs,
        omitPatientResource: true,
        patientRef: `mc_${userId.slice(-8)}`,
        organization: report.sourceLab ? { name: report.sourceLab } : undefined,
        report: {
          effectiveDateTime: report.reportDate ? new Date(report.reportDate) : undefined,
        },
      });
      return Response.json({
        ...bundle,
        disclaimer: aiDisclaimer("api"),
        warning: "Candidate mappings require validation before clinical use.",
      });
    }
    return Response.json({
      resourceType: "Bundle",
      type: "collection",
      timestamp: new Date().toISOString(),
      entry: labs.map((lab) => ({ resource: labToFhirObservation(lab) })),
      disclaimer: aiDisclaimer("api"),
      warning: "Candidate mappings require validation before clinical use.",
    });
  } catch {
    return Response.json({ error: "Failed to build FHIR export" }, { status: 500 });
  }
}
