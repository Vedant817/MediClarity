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
 * Grants/invitations (caregiver, manager, guardian, clinician) are
 * deliberately NOT modelled here yet: until they exist with
 * authority evidence, deny-by-default means only the owner ever
 * resolves a non-self subject. See docs/security/SUBJECT_INVENTORY.md.
 */
import mongoose from "mongoose";
import { isFeatureEnabled } from "./features.ts";
import Membership from "@/models/membership";
import Organization from "@/models/organization";
import Profile from "@/models/profile";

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
): Promise<ResolvedSubject> {
  if (!isFeatureEnabled("familyVault")) {
    return { userId, subjectProfileId: null, isSelf: true, vaultEnabled: false };
  }
  const requested = requestedProfileId?.trim() ?? "";
  if (!requested || requested === "self") {
    const { selfProfile } = await ensureSelfSubject(userId);
    return { userId, subjectProfileId: String(selfProfile._id), isSelf: true, vaultEnabled: true };
  }
  if (!OBJECT_ID_RE.test(requested)) throw new SubjectAccessError();
  const profile = await Profile.findOne({ _id: requested, ownerUserId: userId }).select(
    "_id relation",
  );
  if (!profile) throw new SubjectAccessError();
  return {
    userId,
    subjectProfileId: String(profile._id),
    isSelf: profile.relation === "self",
    vaultEnabled: true,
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
