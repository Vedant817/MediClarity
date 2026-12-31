import { auth } from "@clerk/nextjs/server";
import { z } from "zod";
import connectDB from "@/lib/db";
import { tenantRepos } from "@/server/repositories";
import { getEntitlements } from "@/lib/entitlements";
import { featureDisabledResponse, isFeatureEnabled } from "@/lib/features";
import { normalizeDrugName } from "@/lib/medication-interactions";

async function requireMedicationPlan(userId: string) {
  return (await getEntitlements(userId)).medications;
}

const medicationSchema = z.object({
  name: z.string().trim().min(1).max(200),
  dose: z.string().trim().max(100).optional(),
  frequency: z.string().trim().max(160).optional(),
  // M02: explicit override after a POSSIBLE_DUPLICATE prompt.
  confirmDuplicate: z.boolean().optional(),
});

export async function GET() {
  if (!isFeatureEnabled("medications")) return featureDisabledResponse("medications");
  const { userId } = await auth();
  if (!userId) return Response.json({ error: "Unauthorized" }, { status: 401 });
  // Read-only downgrade fallback (Clinical goal6): a downgraded user can
  // always LIST their own existing medication record; mutations below
  // stay Pro-gated. Nothing is hidden or deleted on downgrade.
  await connectDB();
  const medications = await tenantRepos(userId)
    .medications.find({ userId })
    .sort({ status: 1, createdAt: -1 })
    .lean();
  const reportIds = [
    ...new Set(medications.map((medication) => String(medication.reportId ?? "")).filter(Boolean)),
  ];
  const reports =
    reportIds.length > 0
      ? await tenantRepos(userId)
          .reports.find({ _id: { $in: reportIds }, userId })
          .select("_id sourceLab reportDate createdAt")
          .lean()
      : [];
  const reportById = new Map(
    reports.map((report) => [
      String(report._id),
      {
        _id: String(report._id),
        sourceLab: report.sourceLab ?? null,
        reportDate: report.reportDate ? new Date(report.reportDate).toISOString() : null,
        createdAt: new Date(report.createdAt).toISOString(),
      },
    ]),
  );
  return Response.json({
    medications: medications.map((medication) => ({
      ...medication,
      report: medication.reportId ? (reportById.get(String(medication.reportId)) ?? null) : null,
    })),
  });
}

export async function POST(request: Request) {
  if (!isFeatureEnabled("medications")) return featureDisabledResponse("medications");
  const { userId } = await auth();
  if (!userId) return Response.json({ error: "Unauthorized" }, { status: 401 });
  if (!(await requireMedicationPlan(userId)))
    return Response.json(
      { error: "Medication tools require Pro", upgradeUrl: "/pricing" },
      { status: 402 },
    );
  const parsed = medicationSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "Invalid medication" }, { status: 400 });
  await connectDB();
  const { confirmDuplicate, ...fields } = parsed.data;
  // M02 reconciliation guard: never silently add a second active entry
  // for the same normalized medicine — ask first, record the choice.
  if (!confirmDuplicate) {
    const wanted = normalizeDrugName(fields.name);
    if (wanted) {
      const existing = await tenantRepos(userId)
        .medications.find({ userId, status: "active" })
        .select("name")
        .limit(100)
        .lean<Array<{ _id: unknown; name: string }>>();
      const clash = existing.find((m) => normalizeDrugName(m.name) === wanted);
      if (clash) {
        return Response.json(
          {
            error: "This medicine is already on your active list.",
            code: "POSSIBLE_DUPLICATE",
            existing: { id: String(clash._id), name: clash.name },
          },
          { status: 409 },
        );
      }
    }
  }
  const medication = await tenantRepos(userId).medications.create({
    ...fields,
    userId,
    source: "manual",
    status: "active",
  });
  return Response.json({ medication }, { status: 201 });
}

export async function PATCH(request: Request) {
  if (!isFeatureEnabled("medications")) return featureDisabledResponse("medications");
  const { userId } = await auth();
  if (!userId) return Response.json({ error: "Unauthorized" }, { status: 401 });
  if (!(await requireMedicationPlan(userId)))
    return Response.json(
      { error: "Medication tools require Pro", upgradeUrl: "/pricing" },
      { status: 402 },
    );
  const input = z
    .object({ id: z.string().regex(/^[0-9a-fA-F]{24}$/), status: z.enum(["active", "stopped"]) })
    .safeParse(await request.json().catch(() => null));
  if (!input.success) return Response.json({ error: "Invalid update" }, { status: 400 });
  await connectDB();
  // M01: pending mentions resolve only through the explicit confirm
  // flow (current / previous / incorrect), never the active toggle.
  const current = await tenantRepos(userId)
    .medications.findOne({ _id: input.data.id, userId })
    .select("status")
    .lean();
  if (current?.status === "pending") {
    return Response.json(
      {
        error: "Confirm whether you take this medicine first.",
        code: "PENDING_CONFIRMATION",
      },
      { status: 409 },
    );
  }
  const medication = await tenantRepos(userId).medications.findOneAndUpdate(
    { _id: input.data.id, userId },
    { $set: { status: input.data.status } },
    { new: true },
  );
  if (!medication) return Response.json({ error: "Medication not found" }, { status: 404 });
  return Response.json({ medication });
}
