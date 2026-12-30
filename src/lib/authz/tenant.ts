import type { MembershipStatus } from "../../models/membership.ts";
import type { OrgKind, OrgPlan } from "../../models/organization.ts";
import { isOrgRole, type OrgRole, type TenantContext } from "./policy.ts";

export type TenantMembershipCandidate = {
  orgId: string;
  userId: string;
  role: OrgRole;
  status: MembershipStatus;
  orgKind?: OrgKind;
  personalForUserId?: string;
};

export type ResolveActiveOrgContextInput = {
  userId: string;
  requestedOrgId?: string | null;
  personalOrgId?: string | null;
  memberships: readonly TenantMembershipCandidate[];
};

export type ProfileScopeCandidate = {
  _id?: unknown;
  id?: string;
  orgId: unknown;
  ownerUserId?: string;
};

/**
 * Proposed per-plan family profile caps (P6 T6.7 / ADR-0037).
 * `lab` orgs are B2B tenants and do not host family profiles (`0`).
 */
export const FAMILY_PROFILE_LIMITS: Readonly<Record<OrgPlan, number>> = Object.freeze({
  free: 1,
  pro: 1,
  pro_family: 5,
  lab: 0,
});

export type TenantErrorCode =
  | "UNAUTHENTICATED"
  | "ORG_ACCESS_DENIED"
  | "NO_ACTIVE_PERSONAL_ORG"
  | "PROFILE_ORG_MISMATCH"
  | "PROFILE_SCOPE_MISMATCH"
  | "PROFILE_LIMIT_REACHED"
  | "FAMILY_PROFILES_NOT_SUPPORTED";

export class TenantAccessError extends Error {
  readonly code: TenantErrorCode;
  readonly statusCode: number;

  constructor(code: TenantErrorCode, message: string, statusCode = 403) {
    super(message);
    this.name = "TenantAccessError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

export class FamilyProfileLimitError extends TenantAccessError {
  readonly plan: OrgPlan;
  readonly limit: number;
  readonly existingCount: number;

  constructor(plan: OrgPlan, limit: number, existingCount: number, message?: string) {
    const code: TenantErrorCode =
      limit === 0 ? "FAMILY_PROFILES_NOT_SUPPORTED" : "PROFILE_LIMIT_REACHED";
    super(
      code,
      message ??
        (limit === 0
          ? `Plan '${plan}' does not support family profiles`
          : `Plan '${plan}' allows at most ${limit} profile(s); already has ${existingCount}`),
      403,
    );
    this.name = "FamilyProfileLimitError";
    this.plan = plan;
    this.limit = limit;
    this.existingCount = existingCount;
  }
}

function normalizeId(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (value != null && typeof (value as { toString?: () => string }).toString === "function") {
    const s = String(value).trim();
    return s === "[object Object]" ? "" : s;
  }
  return "";
}

/**
 * N6 server-side active-org resolution:
 * - Never trusts an unverified `requestedOrgId` (cookie/selector).
 * - Requires an `"active"` membership belonging to the authenticated `userId`.
 * - Fails closed if `requestedOrgId` is missing from active memberships, revoked,
 *   still invited, or owned by another user.
 * - When `requestedOrgId` is omitted, falls back strictly to the user's active
 *   personal organization membership and fails closed if absent or revoked.
 */
export function resolveActiveOrgContext(input: ResolveActiveOrgContextInput): TenantContext {
  const userId = typeof input.userId === "string" ? input.userId.trim() : "";
  if (!userId) {
    throw new TenantAccessError("UNAUTHENTICATED", "Authenticated userId is required", 401);
  }

  const ownedMemberships = input.memberships.filter(
    (m) => typeof m.userId === "string" && m.userId === userId && isOrgRole(m.role),
  );

  const requestedOrgId =
    typeof input.requestedOrgId === "string" ? input.requestedOrgId.trim() : "";

  if (requestedOrgId) {
    const activeMatch = ownedMemberships.find(
      (m) => m.orgId === requestedOrgId && m.status === "active",
    );
    if (!activeMatch) {
      throw new TenantAccessError(
        "ORG_ACCESS_DENIED",
        "Requested organization membership is missing, invited, or revoked",
        403,
      );
    }
    return {
      userId,
      orgId: activeMatch.orgId,
      role: activeMatch.role,
    };
  }

  const personalOrgId =
    typeof input.personalOrgId === "string" ? input.personalOrgId.trim() : "";

  const isPersonalMembership = (m: TenantMembershipCandidate): boolean =>
    (personalOrgId !== "" && m.orgId === personalOrgId) ||
    m.personalForUserId === userId ||
    m.orgKind === "personal";

  const personalMembership = ownedMemberships.find(
    (m) => isPersonalMembership(m) && m.status === "active",
  );

  if (!personalMembership) {
    throw new TenantAccessError(
      "NO_ACTIVE_PERSONAL_ORG",
      "No active personal organization membership found for user",
      403,
    );
  }

  return {
    userId,
    orgId: personalMembership.orgId,
    role: personalMembership.role,
  };
}

/**
 * Enforces both cross-organization isolation and active-profile scoping.
 */
export function assertProfileInOrg(profile: ProfileScopeCandidate, ctx: TenantContext): void {
  const ctxOrgId = typeof ctx?.orgId === "string" ? ctx.orgId.trim() : "";
  if (!ctxOrgId) {
    throw new TenantAccessError("UNAUTHENTICATED", "Active organization context is required", 401);
  }

  const profileOrgId = normalizeId(profile?.orgId);
  if (!profileOrgId || profileOrgId !== ctxOrgId) {
    throw new TenantAccessError(
      "PROFILE_ORG_MISMATCH",
      "Profile does not belong to the active organization",
      403,
    );
  }

  if (ctx.profileId !== undefined) {
    const expectedProfileId = ctx.profileId.trim();
    const targetProfileId = normalizeId(profile?.id ?? profile?._id);
    if (!expectedProfileId || !targetProfileId || targetProfileId !== expectedProfileId) {
      throw new TenantAccessError(
        "PROFILE_SCOPE_MISMATCH",
        "Profile does not match the active profile scope",
        403,
      );
    }
  }
}

export function maxProfilesForPlan(plan: OrgPlan): number {
  if (!Object.prototype.hasOwnProperty.call(FAMILY_PROFILE_LIMITS, plan)) {
    throw new TenantAccessError("FAMILY_PROFILES_NOT_SUPPORTED", `Unknown plan '${String(plan)}'`);
  }
  return FAMILY_PROFILE_LIMITS[plan];
}

export function assertFamilyProfileLimit(existingCount: number, plan: OrgPlan): void {
  if (!Number.isInteger(existingCount) || existingCount < 0) {
    throw new RangeError("existingCount must be a non-negative integer");
  }
  const limit = maxProfilesForPlan(plan);
  if (limit === 0 || existingCount >= limit) {
    throw new FamilyProfileLimitError(plan, limit, existingCount);
  }
}
