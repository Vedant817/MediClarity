import { auth } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";
import connectDB from "@/lib/db";
import { appendAuditEvent } from "@/lib/audit-log";
import { featureDisabledResponse, isFeatureEnabled } from "@/lib/features";
import { serializeSubjectInvitation } from "@/lib/subject";
import { tenantRepos } from "@/server/repositories";

export const runtime = "nodejs";

const OBJECT_ID = /^[0-9a-fA-F]{24}$/;

/**
 * F01 invitation revocation (owner only, idempotent for pending
 * invites). Accepted invitations are unaffected — revoking access
 * after acceptance uses grant revocation instead.
 */
export async function POST(
  _req: Request,
  context: { params: Promise<{ profileId: string; invitationId: string }> },
) {
  if (!isFeatureEnabled("familyVault")) return featureDisabledResponse("familyVault");
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { profileId, invitationId } = await context.params;
  if (!OBJECT_ID.test(profileId) || !OBJECT_ID.test(invitationId)) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  await connectDB();
  const repos = tenantRepos(userId);
  const existing = await repos.subjectInvitations.findOne({
    _id: invitationId,
    subjectProfileId: profileId,
    subjectOwnerUserId: userId,
  });
  if (!existing) return NextResponse.json({ error: "Not found" }, { status: 404 });

  if (existing.status !== "pending") {
    return NextResponse.json({ invitation: serializeSubjectInvitation(existing) });
  }
  const invitation = await repos.subjectInvitations.findOneAndUpdate(
    {
      _id: invitationId,
      subjectProfileId: profileId,
      subjectOwnerUserId: userId,
      status: "pending",
    },
    { $set: { status: "revoked", revokedAt: new Date() } },
    { new: true },
  );
  if (!invitation) return NextResponse.json({ error: "Not found" }, { status: 404 });
  await appendAuditEvent({
    scope: userId,
    actorId: userId,
    action: "subject_invitation_revoked",
    resourceType: "subjectInvitation",
    resourceId: String(invitation._id),
    metadata: { subjectProfileId: String(profileId) },
  }).catch(() => undefined);
  return NextResponse.json({ invitation: serializeSubjectInvitation(invitation) });
}
