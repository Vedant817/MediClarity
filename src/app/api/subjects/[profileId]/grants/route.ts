import { auth } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";
import { z } from "zod";
import connectDB from "@/lib/db";
import { appendAuditEvent } from "@/lib/audit-log";
import { featureDisabledResponse, isFeatureEnabled } from "@/lib/features";
import { serializeSubjectGrant } from "@/lib/subject";
import { tenantRepos } from "@/server/repositories";

export const runtime = "nodejs";

const OBJECT_ID = /^[0-9a-fA-F]{24}$/;
const MAX_GRANT_MS = 366 * 86_400_000;

const createSchema = z
  .object({
    granteeUserId: z.string().trim().min(1).max(128),
    access: z.literal("read"),
    expiresAt: z.string().trim().min(1),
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
 * F01 grants (Stage 4): list the grants on a profile the caller
 * owns. Foreign profiles are opaque 404s — grant existence is
 * never revealed across accounts.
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
  const grants = await repos.subjectGrants
    .find({ subjectProfileId: profile._id })
    .sort({ createdAt: -1 })
    .limit(100)
    .lean();
  return NextResponse.json({ grants: grants.map(serializeSubjectGrant) });
}

/**
 * Create a read grant. Only the profile owner can grant (grantees
 * cannot delegate). Authority evidence is mandatory and recorded;
 * any previous active grant to the same grantee for this profile
 * is superseded (revoked) so at most one live grant exists per pair.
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
      { error: "Invalid grant", details: parsed.error.flatten() },
      { status: 400 },
    );
  }
  const { granteeUserId, expiresAt, authorityEvidence } = parsed.data;
  if (granteeUserId === userId) {
    return NextResponse.json(
      {
        error: "You already own this profile; a grant to yourself is not needed.",
        code: "SELF_GRANT",
      },
      { status: 400 },
    );
  }
  const expires = new Date(expiresAt);
  if (!Number.isFinite(expires.getTime()) || expires.getTime() <= Date.now()) {
    return NextResponse.json(
      { error: "expiresAt must be a future date", code: "EXPIRY_INVALID" },
      { status: 400 },
    );
  }
  if (expires.getTime() - Date.now() > MAX_GRANT_MS) {
    return NextResponse.json(
      {
        error: "Grants can last at most 366 days; create a fresh one when it lapses.",
        code: "EXPIRY_TOO_LONG",
      },
      { status: 400 },
    );
  }

  await connectDB();
  const repos = tenantRepos(userId);
  const profile = await repos.profiles
    .findOne({ _id: profileId, ownerUserId: userId })
    .select("_id orgId");
  if (!profile) return NextResponse.json({ error: "Not found" }, { status: 404 });

  await repos.subjectGrants.updateMany(
    { subjectProfileId: profile._id, granteeUserId, status: "active" },
    { $set: { status: "revoked", revokedAt: new Date() } },
  );
  const grant = await repos.subjectGrants.create({
    orgId: profile.orgId,
    subjectProfileId: profile._id,
    subjectOwnerUserId: userId,
    granteeUserId,
    grantedBy: userId,
    access: "read",
    status: "active",
    authorityEvidence,
    expiresAt: expires,
  });
  await appendAuditEvent({
    scope: userId,
    actorId: userId,
    action: "subject_grant_created",
    resourceType: "subjectGrant",
    resourceId: String(grant._id),
    metadata: { subjectProfileId: String(profile._id), granteeUserId, access: "read" },
  }).catch(() => undefined);

  return NextResponse.json({ grant: serializeSubjectGrant(grant) }, { status: 201 });
}
