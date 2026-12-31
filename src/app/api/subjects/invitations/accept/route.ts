import { auth } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";
import { z } from "zod";
import connectDB from "@/lib/db";
import { appendAuditEvent } from "@/lib/audit-log";
import { featureDisabledResponse, isFeatureEnabled } from "@/lib/features";
import {
  hashInvitationToken,
  serializeSubjectGrant,
  serializeSubjectInvitation,
} from "@/lib/subject";
import { systemRepos, tenantRepos } from "@/server/repositories";

export const runtime = "nodejs";

const acceptSchema = z.object({ token: z.string().trim().min(32).max(200) }).strict();

function invalid() {
  return NextResponse.json(
    { error: "This invitation is invalid, expired, or already used.", code: "INVITATION_INVALID" },
    { status: 404 },
  );
}

/**
 * F01 invitation acceptance (bearer-token local sink model):
 * presenting a valid pending token as the signed-in user consumes
 * it permanently and mints a read grant for the invited subject.
 * The grant inherits the invitation's authority evidence and
 * expiry. Owners accepting their own invitation is rejected;
 * every failure mode is the same opaque 404.
 */
export async function POST(request: Request) {
  if (!isFeatureEnabled("familyVault")) return featureDisabledResponse("familyVault");
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const parsed = acceptSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid token" }, { status: 400 });

  await connectDB();
  const invitation = await systemRepos.subjectInvitationsByTokenHash.findOne(
    hashInvitationToken(parsed.data.token),
  );
  if (
    !invitation ||
    invitation.status !== "pending" ||
    new Date(invitation.expiresAt).getTime() <= Date.now()
  ) {
    return invalid();
  }
  if (invitation.subjectOwnerUserId === userId) {
    return NextResponse.json(
      { error: "You cannot accept your own invitation.", code: "SELF_INVITATION" },
      { status: 400 },
    );
  }

  const grantorId = invitation.subjectOwnerUserId;
  const grantorRepos = tenantRepos(grantorId);

  // Claim first (atomic single-use): only the winner mints the grant.
  const claimed = await grantorRepos.subjectInvitations.findOneAndUpdate(
    { _id: invitation._id, status: "pending" },
    { $set: { status: "accepted", acceptedByUserId: userId, acceptedAt: new Date() } },
    { new: true },
  );
  if (!claimed) return invalid();

  await grantorRepos.subjectGrants.updateMany(
    { subjectProfileId: invitation.subjectProfileId, granteeUserId: userId, status: "active" },
    { $set: { status: "revoked", revokedAt: new Date() } },
  );
  const grant = await grantorRepos.subjectGrants.create({
    orgId: invitation.orgId,
    subjectProfileId: invitation.subjectProfileId,
    subjectOwnerUserId: grantorId,
    granteeUserId: userId,
    grantedBy: grantorId,
    access: "read",
    status: "active",
    authorityEvidence: invitation.authorityEvidence,
    expiresAt: invitation.expiresAt,
  });
  await appendAuditEvent({
    scope: grantorId,
    actorId: userId,
    action: "subject_invitation_accepted",
    resourceType: "subjectInvitation",
    resourceId: String(invitation._id),
    metadata: { subjectProfileId: String(invitation.subjectProfileId), grantId: String(grant._id) },
  }).catch(() => undefined);
  await appendAuditEvent({
    scope: grantorId,
    actorId: grantorId,
    action: "subject_grant_created",
    resourceType: "subjectGrant",
    resourceId: String(grant._id),
    metadata: {
      subjectProfileId: String(invitation.subjectProfileId),
      granteeUserId: userId,
      access: "read",
      via: "invitation",
    },
  }).catch(() => undefined);

  return NextResponse.json({
    invitation: serializeSubjectInvitation(claimed),
    grant: serializeSubjectGrant(grant),
  });
}
