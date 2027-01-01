import { auth } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";
import { z } from "zod";
import connectDB from "@/lib/db";
import { appendAuditEvent } from "@/lib/audit-log";
import { featureDisabledResponse, isFeatureEnabled } from "@/lib/features";
import { mintInvitationToken, serializeSubjectInvitation } from "@/lib/subject";
import { tenantRepos } from "@/server/repositories";

export const runtime = "nodejs";

const OBJECT_ID = /^[0-9a-fA-F]{24}$/;
const MAX_INVITE_MS = 7 * 86_400_000;

const createSchema = z
  .object({
    invitedEmail: z.string().trim().max(320).optional(),
    access: z.literal("read"),
    expiresAt: z.string().trim().min(1).optional(),
    authorityEvidence: z
      .object({
        kind: z.enum(["self-attestation", "guardian-authority", "written-consent"]),
        reference: z.string().trim().max(300).optional(),
      })
      .strict(),
  })
  .strict();

function gated() {
  return isFeatureEnabled("familyVault") ? null : featureDisabledResponse("familyVault");
}

/**
 * F01 invitations (local delivery sink): list invitations on a
 * profile the caller owns. Token material is never returned here —
 * the plaintext token exists only in the creation response.
 */
export async function GET(_req: Request, context: { params: Promise<{ profileId: string }> }) {
  const blocked = gated();
  if (blocked) return blocked;
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { profileId } = await context.params;
  if (!OBJECT_ID.test(profileId)) return NextResponse.json({ error: "Not found" }, { status: 404 });
  await connectDB();
  const repos = tenantRepos(userId);
  const profile = await repos.profiles
    .findOne({ _id: profileId, ownerUserId: userId })
    .select("_id");
  if (!profile) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const invitations = await repos.subjectInvitations
    .find({ subjectProfileId: profile._id })
    .sort({ createdAt: -1 })
    .limit(100)
    .lean();
  return NextResponse.json({ invitations: invitations.map(serializeSubjectInvitation) });
}

/**
 * Mint a single-use invitation. LOCAL SINK ONLY: nothing is sent
 * anywhere — the token is returned once to the inviting owner so
 * they can deliver it through a channel they already trust. Only
 * its SHA-256 hash is stored. Default expiry 7 days (the maximum).
 */
export async function POST(request: Request, context: { params: Promise<{ profileId: string }> }) {
  const blocked = gated();
  if (blocked) return blocked;
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { profileId } = await context.params;

  const parsed = createSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid invitation", details: parsed.error.flatten() },
      { status: 400 },
    );
  }
  const expires = parsed.data.expiresAt
    ? new Date(parsed.data.expiresAt)
    : new Date(Date.now() + MAX_INVITE_MS);
  if (!Number.isFinite(expires.getTime()) || expires.getTime() <= Date.now()) {
    return NextResponse.json(
      { error: "expiresAt must be a future date", code: "EXPIRY_INVALID" },
      { status: 400 },
    );
  }
  if (expires.getTime() - Date.now() > MAX_INVITE_MS) {
    return NextResponse.json(
      { error: "Invitations can last at most 7 days.", code: "EXPIRY_TOO_LONG" },
      { status: 400 },
    );
  }

  await connectDB();
  const repos = tenantRepos(userId);
  const profile = await repos.profiles
    .findOne({ _id: profileId, ownerUserId: userId })
    .select("_id orgId");
  if (!profile) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const { token, tokenHash } = mintInvitationToken();
  const invitation = await repos.subjectInvitations.create({
    orgId: profile.orgId,
    subjectProfileId: profile._id,
    subjectOwnerUserId: userId,
    invitedBy: userId,
    invitedEmail: parsed.data.invitedEmail ?? null,
    tokenHash,
    access: "read",
    status: "pending",
    authorityEvidence: parsed.data.authorityEvidence,
    expiresAt: expires,
  });
  await appendAuditEvent({
    scope: userId,
    actorId: userId,
    action: "subject_invitation_created",
    resourceType: "subjectInvitation",
    resourceId: String(invitation._id),
    metadata: { subjectProfileId: String(profile._id), access: "read" },
  }).catch(() => undefined);

  return NextResponse.json(
    {
      invitation: serializeSubjectInvitation(invitation),
      token,
      delivery: {
        sink: "local",
        notice:
          "Local delivery sink: no message was sent. This token is shown once — share it with the invitee through a channel you already trust.",
      },
    },
    { status: 201 },
  );
}
