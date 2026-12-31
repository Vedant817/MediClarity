import { auth } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";
import connectDB from "@/lib/db";
import { effectiveGrantStatus, ensureSelfSubject } from "@/lib/subject";
import { featureDisabledResponse, isFeatureEnabled } from "@/lib/features";
import { systemRepos, tenantRepos } from "@/server/repositories";

export const runtime = "nodejs";

/**
 * F01 accessible subjects for the caller: every profile they own
 * (self ensured idempotently) plus each profile an active,
 * unexpired grant lets them read. This is the server-truth list a
 * future profile switcher renders — clients never decide access.
 */
export async function GET() {
  if (!isFeatureEnabled("familyVault")) return featureDisabledResponse("familyVault");
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  await connectDB();
  await ensureSelfSubject(userId);

  const repos = tenantRepos(userId);
  const [own, grants] = await Promise.all([
    repos.profiles
      .find({})
      .select("_id displayName relation isMinor")
      .sort({ relation: 1, createdAt: 1 })
      .lean(),
    repos.subjectGrantsByGrantee
      .find({ status: "active", expiresAt: { $gt: new Date() } })
      .select("subjectProfileId expiresAt")
      .lean(),
  ]);

  const grantedIds = [
    ...new Set(
      grants
        .filter((g) => effectiveGrantStatus(g) === "active")
        .map((g) => String(g.subjectProfileId)),
    ),
  ];
  const grantedProfiles = grantedIds.length
    ? await systemRepos.profilesById
        .find(grantedIds)
        .select("_id displayName relation isMinor ownerUserId")
        .lean()
    : [];
  const expiryByProfile = new Map(
    grants.map((g) => [String(g.subjectProfileId), new Date(g.expiresAt).toISOString()]),
  );

  return NextResponse.json({
    subjects: [
      ...own.map((p) => ({
        profileId: String(p._id),
        displayName: p.displayName,
        relation: p.relation,
        isMinor: p.isMinor === true,
        viaGrant: false,
        access: "owner" as const,
        grantExpiresAt: null,
      })),
      ...grantedProfiles
        .filter((p) => String(p.ownerUserId) !== userId)
        .map((p) => ({
          profileId: String(p._id),
          displayName: p.displayName,
          relation: p.relation,
          isMinor: p.isMinor === true,
          viaGrant: true,
          access: "read" as const,
          grantExpiresAt: expiryByProfile.get(String(p._id)) ?? null,
        })),
    ],
  });
}
