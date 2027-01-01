import { auth } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";
import connectDB from "@/lib/db";
import { appendAuditEvent } from "@/lib/audit-log";
import { featureDisabledResponse, isFeatureEnabled } from "@/lib/features";
import { serializeSubjectGrant } from "@/lib/subject";
import { tenantRepos } from "@/server/repositories";

export const runtime = "nodejs";

const OBJECT_ID = /^[0-9a-fA-F]{24}$/;

/**
 * F01 grant revocation (owner only, idempotent). Takes effect
 * immediately: the grantee's next subject resolution fails with
 * the same opaque 404 as if the grant never existed.
 */
export async function POST(
  _req: Request,
  context: { params: Promise<{ profileId: string; grantId: string }> },
) {
  if (!isFeatureEnabled("familyVault")) return featureDisabledResponse("familyVault");
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { profileId, grantId } = await context.params;
  if (!OBJECT_ID.test(profileId) || !OBJECT_ID.test(grantId)) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  await connectDB();
  const repos = tenantRepos(userId);
  const existing = await repos.subjectGrants.findOne({
    _id: grantId,
    subjectProfileId: profileId,
    subjectOwnerUserId: userId,
  });
  if (!existing) return NextResponse.json({ error: "Not found" }, { status: 404 });

  if (existing.status === "revoked") {
    return NextResponse.json({ grant: serializeSubjectGrant(existing) });
  }
  const grant = await repos.subjectGrants.findOneAndUpdate(
    { _id: grantId, subjectProfileId: profileId, subjectOwnerUserId: userId },
    { $set: { status: "revoked", revokedAt: new Date() } },
    { new: true },
  );
  if (!grant) return NextResponse.json({ error: "Not found" }, { status: 404 });
  await appendAuditEvent({
    scope: userId,
    actorId: userId,
    action: "subject_grant_revoked",
    resourceType: "subjectGrant",
    resourceId: String(grant._id),
    metadata: { subjectProfileId: String(profileId), granteeUserId: grant.granteeUserId },
  }).catch(() => undefined);
  return NextResponse.json({ grant: serializeSubjectGrant(grant) });
}
