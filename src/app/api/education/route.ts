import { auth } from "@clerk/nextjs/server";
import connectDB from "@/lib/db";
import { getEntitlements } from "@/lib/entitlements";
import { tenantRepos } from "@/server/repositories";
import { featureDisabledResponse, isFeatureEnabled } from "@/lib/features";

export async function GET() {
  if (!isFeatureEnabled("medications")) return featureDisabledResponse("medications");
  const { userId } = await auth();
  if (!userId) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const entitlements = await getEntitlements(userId);
  if (!entitlements.education)
    return Response.json(
      { error: "Education cards require Pro", upgradeUrl: "/pricing" },
      { status: 402 },
    );
  await connectDB();
  const cards = await tenantRepos(userId)
    .educationCards.find({ userId })
    .sort({ createdAt: -1 })
    .limit(60)
    .lean();
  return Response.json({ cards });
}
