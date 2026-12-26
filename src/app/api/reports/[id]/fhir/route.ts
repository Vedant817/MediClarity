import { auth } from "@clerk/nextjs/server";
import connectDB from "@/lib/db";
import { labToFhirObservation } from "@/lib/fhir";
import { tenantRepos } from "@/server/repositories";
import type { NormalizedLab } from "@/lib/labs";
import { appendAuditEvent } from "@/lib/audit-log";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { userId } = await auth();
  if (!userId) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  await connectDB();
  const report = await tenantRepos(userId)
    .reports.findOne({ _id: id, userId })
    .select({ _id: 1 })
    .lean();
  if (!report) return Response.json({ error: "Report not found" }, { status: 404 });
  const labs = await tenantRepos(userId)
    .labs.find({ reportId: id, userId })
    .lean<NormalizedLab[]>();
  await appendAuditEvent({
    scope: userId,
    actorId: userId,
    action: "export_fhir",
    resourceType: "report",
    resourceId: id,
    metadata: { labs: labs.length },
  });
  return Response.json({
    resourceType: "Bundle",
    type: "collection",
    timestamp: new Date().toISOString(),
    entry: labs.map((lab) => ({ resource: labToFhirObservation(lab) })),
    warning: "Candidate mappings require validation before clinical use.",
  });
}
