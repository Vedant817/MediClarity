export const ORG_ROLES = [
  "owner",
  "admin",
  "member",
  "lab_staff",
  "clinician_viewer",
  "billing",
  "developer",
] as const;

export type OrgRole = (typeof ORG_ROLES)[number];

export const ORG_ACTIONS = [
  "org:read",
  "org:update",
  "members:invite",
  "members:remove",
  "members:change_role",
  "profiles:manage",
  "reports:create",
  "reports:read",
  "reports:delete",
  "labs:correct",
  "shares:create",
  "shares:revoke",
  "apikeys:manage",
  "webhooks:manage",
  "billing:read",
  "billing:manage",
  "audit:read",
  "bulk:upload",
  "export:data",
  "account:erase",
] as const;

export type OrgAction = (typeof ORG_ACTIONS)[number];

export type TenantContext = {
  userId: string;
  orgId: string;
  role: OrgRole;
  profileId?: string;
};

export type AuthzResource = {
  orgId?: string;
  ownerUserId?: string;
  profileId?: string;
  targetRole?: OrgRole;
};

export type RolePermissionRow = Readonly<Record<OrgAction, boolean>>;
export type RolePermissionMatrix = Readonly<Record<OrgRole, RolePermissionRow>>;

function freezeRoleRow(granted: readonly OrgAction[]): RolePermissionRow {
  const grantedSet = new Set<OrgAction>(granted);
  const row = {} as Record<OrgAction, boolean>;
  for (const action of ORG_ACTIONS) {
    row[action] = grantedSet.has(action);
  }
  return Object.freeze(row);
}

/**
 * Exhaustive RBAC matrix across all organization roles and actions.
 *
 * Security invariants enforced here:
 * - `clinician_viewer`: strictly read-only (`org:read`, `reports:read`).
 * - `billing`: denied all PHI, clinical, member, and developer actions.
 * - `developer`: manages API keys and webhooks without org/billing/PHI/erasure access.
 * - `lab_staff`: creates/reads/bulk-uploads reports, corrects labs, and manages shares
 *   without billing, org settings, member management, developer keys, or erasure.
 * - `account:erase`: strictly `owner` only.
 */
export const ROLE_PERMISSIONS: RolePermissionMatrix = Object.freeze({
  owner: freezeRoleRow(ORG_ACTIONS),
  admin: freezeRoleRow([
    "org:read",
    "org:update",
    "members:invite",
    "members:remove",
    "members:change_role",
    "profiles:manage",
    "reports:create",
    "reports:read",
    "reports:delete",
    "labs:correct",
    "shares:create",
    "shares:revoke",
    "apikeys:manage",
    "webhooks:manage",
    "billing:read",
    "audit:read",
    "bulk:upload",
    "export:data",
  ]),
  member: freezeRoleRow([
    "org:read",
    "profiles:manage",
    "reports:create",
    "reports:read",
    "reports:delete",
    "labs:correct",
    "shares:create",
    "shares:revoke",
    "export:data",
  ]),
  lab_staff: freezeRoleRow([
    "org:read",
    "reports:create",
    "reports:read",
    "labs:correct",
    "shares:create",
    "shares:revoke",
    "bulk:upload",
  ]),
  clinician_viewer: freezeRoleRow(["org:read", "reports:read"]),
  billing: freezeRoleRow(["org:read", "billing:read", "billing:manage"]),
  developer: freezeRoleRow(["org:read", "apikeys:manage", "webhooks:manage"]),
});

export class ForbiddenError extends Error {
  readonly code = "FORBIDDEN" as const;
  readonly statusCode = 403 as const;
  readonly action: OrgAction;
  readonly role?: OrgRole;

  constructor(action: OrgAction, role?: OrgRole, message?: string) {
    super(message ?? `Role '${role ?? "unknown"}' is not permitted to perform '${action}'`);
    this.name = "ForbiddenError";
    this.action = action;
    this.role = role;
  }
}

export function isOrgRole(value: unknown): value is OrgRole {
  return typeof value === "string" && (ORG_ROLES as readonly string[]).includes(value);
}

export function can(
  ctx: TenantContext | null | undefined,
  action: OrgAction,
  resource?: AuthzResource,
): boolean {
  if (!ctx || typeof ctx.userId !== "string" || ctx.userId.trim().length === 0) {
    return false;
  }
  if (typeof ctx.orgId !== "string" || ctx.orgId.trim().length === 0) {
    return false;
  }
  if (!isOrgRole(ctx.role)) {
    return false;
  }
  if (resource?.orgId !== undefined && resource.orgId !== ctx.orgId) {
    return false;
  }
  if (
    ctx.profileId !== undefined &&
    resource?.profileId !== undefined &&
    resource.profileId !== ctx.profileId
  ) {
    return false;
  }
  if (
    (action === "members:remove" || action === "members:change_role") &&
    resource?.targetRole === "owner" &&
    ctx.role !== "owner"
  ) {
    return false;
  }

  const row = ROLE_PERMISSIONS[ctx.role];
  return Object.prototype.hasOwnProperty.call(row, action) && row[action] === true;
}

export function assertCan(
  ctx: TenantContext | null | undefined,
  action: OrgAction,
  resource?: AuthzResource,
): void {
  if (!can(ctx, action, resource)) {
    throw new ForbiddenError(action, ctx && isOrgRole(ctx.role) ? ctx.role : undefined);
  }
}
