import { auth } from "@clerk/nextjs/server";
import { z } from "zod";
import connectDB from "@/lib/db";
import { tenantRepos } from "@/server/repositories";
import { getEntitlements } from "@/lib/entitlements";
import { featureDisabledResponse, isFeatureEnabled } from "@/lib/features";

export const runtime = "nodejs";

const confirmSchema = z
  .object({
    id: z.string().regex(/^[0-9a-fA-F]{24}$/),
    decision: z.enum(["current", "previous", "incorrect"]),
  })
  .strict();

/**
 * M01 confirmation for extracted medicine mentions: the user resolves
 * each pending mention as currently taking (→ active), previously
 * took (→ stopped), or an incorrect extraction (→ deleted). Only
 * confirmed-current medicines enter counts, interaction scans, chat
 * and visit lists.
 */
export async function POST(request: Request) {
  if (!isFeatureEnabled("medications")) return featureDisabledResponse("medications");
  const { userId } = await auth();
  if (!userId) return Response.json({ error: "Unauthorized" }, { status: 401 });
  if (!(await getEntitlements(userId)).medications)
    return Response.json(
      { error: "Medication tools require Pro", upgradeUrl: "/pricing" },
      { status: 402 },
    );
  const parsed = confirmSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "Invalid confirmation" }, { status: 400 });
  await connectDB();
  const existing = await tenantRepos(userId)
    .medications.findOne({ _id: parsed.data.id, userId })
    .select("status profileId reportId")
    .lean();
  if (!existing) return Response.json({ error: "Medication not found" }, { status: 404 });
  if (existing.status !== "pending") {
    return Response.json(
      { error: "This medicine does not need confirmation.", code: "NOT_PENDING" },
      { status: 409 },
    );
  }
  if (parsed.data.decision === "incorrect") {
    await tenantRepos(userId).medications.deleteOne({ _id: parsed.data.id, userId });
    return Response.json({ deleted: true });
  }
  // F01: a confirmed mention inherits its source report's subject
  // when it has none stored (legacy pending rows).
  let inheritedProfileId = existing.profileId ?? null;
  if (!inheritedProfileId && existing.reportId) {
    const sourceReport = await tenantRepos(userId)
      .reports.findOne({ _id: existing.reportId, userId })
      .select("profileId")
      .lean();
    inheritedProfileId = sourceReport?.profileId ?? null;
  }
  const medication = await tenantRepos(userId).medications.findOneAndUpdate(
    { _id: parsed.data.id, userId, status: "pending" },
    {
      $set: {
        status: parsed.data.decision === "current" ? "active" : "stopped",
        confirmedAt: new Date(),
        profileId: inheritedProfileId,
      },
    },
    { new: true },
  );
  if (!medication) {
    return Response.json(
      { error: "This medicine does not need confirmation.", code: "NOT_PENDING" },
      { status: 409 },
    );
  }
  return Response.json({ medication });
}
