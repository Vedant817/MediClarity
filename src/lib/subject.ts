/**
 * F01 subject contract (Stage 4 groundwork, reliability plan §7).
 *
 * Today every record is keyed by the uploading account (`userId`).
 * The subject contract layers the *person the record is about* on
 * top without rewriting history: reports/labs carry an optional
 * `profileId` (null/absent = the account holder's own "self"
 * profile, which is where every legacy record lands).
 *
 * Behind FEATURE_FAMILY_VAULT (default-off):
 * - flag off: resolution is the legacy identity — any requested
 *   profile is ignored and the caller sees exactly their own
 *   records, byte-for-byte the pre-F01 behaviour;
 * - flag on: a requested profile must be a Profile owned by the
 *   caller (ownerUserId === caller), resolved server-side; foreign
 *   or unknown ids fail with one opaque error so existence of other
 *   tenants' profiles is never leaked. "self" (or no parameter)
 *   resolves through an idempotent personal-org + self-profile
 *   ensure, per ADR-0037.
 *
 * Grants (caregiver read access with expiry/revocation and recorded
 * authority evidence) are modelled in SubjectGrant: a grantee
 * resolves a subject read-only, never for writes, and can never
 * delegate (grant creation requires profile ownership). Manager,
 * guardian-enforcement and clinician-expansion semantics beyond
 * read grants remain future work. See docs/security/SUBJECT_INVENTORY.md.
 */
import { createHash, randomBytes } from "node:crypto";
import mongoose from "mongoose";
import { isFeatureEnabled } from "./features.ts";
import Membership from "@/models/membership";
import Organization from "@/models/organization";
import Profile from "@/models/profile";
import SubjectGrant from "@/models/subjectGrant";

export class SubjectAccessError extends Error {
  readonly code = "SUBJECT_NOT_FOUND";
  readonly statusCode = 404;
  constructor() {
    super("Profile not found");
    this.name = "SubjectAccessError";
  }
}

/** subjectProfileId null = legacy self records (profileId null/absent). */
export type ResolvedSubject = {
  userId: string;
  /** Profile _id for non-self subjects; the self profile id for self when the vault is on. */
  subjectProfileId: string | null;
  isSelf: boolean;
  vaultEnabled: boolean;
  /** Account that owns the subject's records (== userId unless accessed via grant). */
  subjectOwnerUserId: string;
  /** True when access comes from an active SubjectGrant rather than ownership. */
  viaGrant: boolean;
  /** "owner" full access; "read" for grantees (write paths must reject). */
  access: "owner" | "read";
};

const OBJECT_ID_RE = /^[0-9a-fA-F]{24}$/;

/**
 * Idempotently ensure the caller's personal organization, owner
 * membership and self profile (ADR-0037 shape). Only called when
 * the vault flag is on; races resolve through the unique sparse
 * personalForUserId index by re-reading.
 */
export async function ensureSelfSubject(userId: string) {
  let org = await Organization.findOne({ personalForUserId: userId });
  if (!org) {
    try {
      org = await Organization.create({
        kind: "personal",
        name: "Personal",
        region: "IN",
        ownerUserId: userId,
        plan: "pro_family",
        personalForUserId: userId,
      });
    } catch {
      org = await Organization.findOne({ personalForUserId: userId });
      if (!org) throw new Error("personal organization could not be created");
    }
  }
  await Membership.findOneAndUpdate(
    { orgId: org._id, userId },
    { $setOnInsert: { role: "owner", status: "active" } },
    { upsert: true, new: true },
  );
  let self = await Profile.findOne({ orgId: org._id, ownerUserId: userId, relation: "self" });
  if (!self) {
    self = await Profile.create({
      orgId: org._id,
      ownerUserId: userId,
      displayName: "Self",
      relation: "self",
      isMinor: false,
      authorityConfirmedAt: new Date(),
    });
  }
  return { org, selfProfile: self };
}

/**
 * Resolve the active subject server-side. `requestedProfileId` is
 * untrusted client input: it is only ever compared against the
 * caller's own profiles in the database.
 */
export async function resolveSubject(
  userId: string,
  requestedProfileId?: string | null,
  options: { forWrite?: boolean } = {},
): Promise<ResolvedSubject> {
  if (!isFeatureEnabled("familyVault")) {
    return {
      userId,
      subjectProfileId: null,
      isSelf: true,
      vaultEnabled: false,
      subjectOwnerUserId: userId,
      viaGrant: false,
      access: "owner",
    };
  }
  const requested = requestedProfileId?.trim() ?? "";
  if (!requested || requested === "self") {
    const { selfProfile } = await ensureSelfSubject(userId);
    return {
      userId,
      subjectProfileId: String(selfProfile._id),
      isSelf: true,
      vaultEnabled: true,
      subjectOwnerUserId: userId,
      viaGrant: false,
      access: "owner",
    };
  }
  if (!OBJECT_ID_RE.test(requested)) throw new SubjectAccessError();
  const profile = await Profile.findOne({ _id: requested, ownerUserId: userId }).select(
    "_id relation",
  );
  if (profile) {
    return {
      userId,
      subjectProfileId: String(profile._id),
      isSelf: profile.relation === "self",
      vaultEnabled: true,
      subjectOwnerUserId: userId,
      viaGrant: false,
      access: "owner",
    };
  }
  // Grantee path: an active, unexpired read grant is the ONLY way a
  // non-owner resolves a subject, and never for writes. Every other
  // case collapses to the same opaque error.
  if (!options.forWrite) {
    const grantedProfile = await Profile.findOne({ _id: requested }).select("_id ownerUserId");
    if (grantedProfile) {
      const grant = await SubjectGrant.findOne({
        subjectProfileId: grantedProfile._id,
        subjectOwnerUserId: grantedProfile.ownerUserId,
        granteeUserId: userId,
        status: "active",
        expiresAt: { $gt: new Date() },
      }).select("_id access");
      if (grant && grant.access === "read") {
        return {
          userId,
          subjectProfileId: String(grantedProfile._id),
          isSelf: false,
          vaultEnabled: true,
          subjectOwnerUserId: grantedProfile.ownerUserId,
          viaGrant: true,
          access: "read",
        };
      }
    }
  }
  throw new SubjectAccessError();
}

/** Mongo fragment excluding F01-quarantined records (legacy rows predate the field). */
export function notQuarantinedFilter(): Record<string, unknown> {
  return { subjectQuarantined: { $ne: true } };
}

/**
 * Does a record's stored profileId belong to this resolved subject?
 * Legacy null-profile records belong to self. With the vault off,
 * everything matches (legacy identity — no scoping).
 */
export function profileMatchesSubject(profileId: unknown, subject: ResolvedSubject): boolean {
  if (!subject.vaultEnabled) return true;
  const pid = profileId ? String(profileId) : null;
  if (subject.isSelf) return pid === null || pid === subject.subjectProfileId;
  return pid === subject.subjectProfileId;
}

/** Single-use invitation token: 32 random bytes, stored only as sha256. */
export function mintInvitationToken(): { token: string; tokenHash: string } {
  const token = randomBytes(32).toString("base64url");
  return { token, tokenHash: hashInvitationToken(token) };
}

export function hashInvitationToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function serializeSubjectInvitation(invitation: {
  _id: unknown;
  subjectProfileId: unknown;
  subjectOwnerUserId: string;
  invitedBy: string;
  invitedEmail?: string | null;
  access: string;
  status: string;
  authorityEvidence: { kind: string; reference?: string } | undefined;
  expiresAt: Date;
  acceptedByUserId?: string | null;
  acceptedAt?: Date | null;
  revokedAt?: Date | null;
  createdAt?: Date;
  updatedAt?: Date;
}) {
  const expired =
    invitation.status === "pending" && new Date(invitation.expiresAt).getTime() <= Date.now();
  return {
    id: String(invitation._id),
    subjectProfileId: String(invitation.subjectProfileId),
    subjectOwnerUserId: invitation.subjectOwnerUserId,
    invitedBy: invitation.invitedBy,
    invitedEmail: invitation.invitedEmail ?? null,
    access: invitation.access,
    status: expired ? "expired" : invitation.status,
    authorityEvidence: invitation.authorityEvidence ?? null,
    expiresAt: new Date(invitation.expiresAt).toISOString(),
    acceptedByUserId: invitation.acceptedByUserId ?? null,
    acceptedAt: invitation.acceptedAt ? new Date(invitation.acceptedAt).toISOString() : null,
    revokedAt: invitation.revokedAt ? new Date(invitation.revokedAt).toISOString() : null,
    createdAt: invitation.createdAt ? new Date(invitation.createdAt).toISOString() : null,
    updatedAt: invitation.updatedAt ? new Date(invitation.updatedAt).toISOString() : null,
  };
}

/** Effective status for serialization (expired is derived, never stored). */
export function effectiveGrantStatus(grant: {
  status: string;
  expiresAt: Date;
}): "active" | "revoked" | "expired" {
  if (grant.status === "revoked") return "revoked";
  return grant.expiresAt.getTime() <= Date.now() ? "expired" : "active";
}

export function serializeSubjectGrant(grant: {
  _id: unknown;
  subjectProfileId: unknown;
  subjectOwnerUserId: string;
  granteeUserId: string;
  grantedBy: string;
  access: string;
  status: string;
  authorityEvidence: { kind: string; reference?: string } | undefined;
  expiresAt: Date;
  revokedAt?: Date | null;
  createdAt?: Date;
  updatedAt?: Date;
}) {
  return {
    id: String(grant._id),
    subjectProfileId: String(grant.subjectProfileId),
    subjectOwnerUserId: grant.subjectOwnerUserId,
    granteeUserId: grant.granteeUserId,
    grantedBy: grant.grantedBy,
    access: grant.access,
    status: effectiveGrantStatus(grant),
    authorityEvidence: grant.authorityEvidence ?? null,
    expiresAt: new Date(grant.expiresAt).toISOString(),
    revokedAt: grant.revokedAt ? new Date(grant.revokedAt).toISOString() : null,
    createdAt: grant.createdAt ? new Date(grant.createdAt).toISOString() : null,
    updatedAt: grant.updatedAt ? new Date(grant.updatedAt).toISOString() : null,
  };
}

/**
 * Mongo fragment (to be $and-ed with the caller's other conditions)
 * selecting exactly this subject's records within the caller's own
 * account scope. Legacy null-profile rows belong to self.
 */
export function subjectMongoFilter(subject: ResolvedSubject): Record<string, unknown> {
  if (!subject.vaultEnabled) return {};
  if (subject.isSelf) {
    return {
      $or: [
        { profileId: null },
        { profileId: { $exists: false } },
        ...(subject.subjectProfileId
          ? [{ profileId: new mongoose.Types.ObjectId(subject.subjectProfileId) }]
          : []),
      ],
    };
  }
  return { profileId: new mongoose.Types.ObjectId(subject.subjectProfileId as string) };
}
