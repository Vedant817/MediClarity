import { auth } from "@clerk/nextjs/server";
import { z } from "zod";
import { track } from "@/lib/analytics";
import connectDB from "@/lib/db";
import { ONBOARDING_GOAL_IDS } from "@/lib/onboarding";
import { tenantRepos } from "@/server/repositories";

const goalSchema = z.object({ goal: z.enum(ONBOARDING_GOAL_IDS) });

export async function GET() {
  const { userId } = await auth();
  if (!userId) return Response.json({ error: "Unauthorized" }, { status: 401 });
  await connectDB();
  const preference = await tenantRepos(userId)
    .preferences.findOne({ userId })
    .select({ onboardingGoal: 1 })
    .lean<{ onboardingGoal?: string | null }>();
  return Response.json({ goal: preference?.onboardingGoal ?? null });
}

export async function POST(request: Request) {
  const { userId } = await auth();
  if (!userId) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const parsed = goalSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "Unknown goal" }, { status: 400 });
  await connectDB();
  await tenantRepos(userId).preferences.findOneAndUpdate(
    { userId },
    { $set: { onboardingGoal: parsed.data.goal } },
    { upsert: true, setDefaultsOnInsert: true },
  );
  void track("onboarding_goal_selected", { goal: parsed.data.goal }, { distinctId: userId });
  return Response.json({ goal: parsed.data.goal });
}
