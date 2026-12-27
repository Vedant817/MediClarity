// T2.2: server-derived tenant context required by every tenant repository.
// Identity always originates from Clerk auth() or a verified API key (N6).
import type { OrgRole } from "../../lib/authz/policy.ts";

export interface TenantContext {
  readonly userId: string;
  readonly orgId?: string;
  readonly role?: OrgRole;
  readonly profileId?: string;
}

export class TenantContextError extends Error {
  readonly code = "INVALID_TENANT_CONTEXT";
  constructor(message: string) {
    super(message);
    this.name = "TenantContextError";
  }
}

export function createTenantContext(
  userId: string,
  extra?: Omit<TenantContext, "userId">,
): TenantContext {
  if (typeof userId !== "string" || userId.trim().length === 0) {
    throw new TenantContextError("TenantContext requires a non-empty userId");
  }
  const normalized = userId.trim();
  if (extra?.orgId !== undefined && (typeof extra.orgId !== "string" || !extra.orgId.trim())) {
    throw new TenantContextError("TenantContext orgId must be a non-empty string when set");
  }
  if (
    extra?.profileId !== undefined &&
    (typeof extra.profileId !== "string" || !extra.profileId.trim())
  ) {
    throw new TenantContextError("TenantContext profileId must be a non-empty string when set");
  }
  return Object.freeze({
    userId: normalized,
    ...(extra?.orgId ? { orgId: extra.orgId.trim() } : {}),
    ...(extra?.role ? { role: extra.role } : {}),
    ...(extra?.profileId ? { profileId: extra.profileId.trim() } : {}),
  });
}

export function assertTenantContext(ctx: TenantContext): TenantContext {
  if (!ctx || typeof ctx.userId !== "string" || ctx.userId.trim().length === 0) {
    throw new TenantContextError("TenantContext requires a non-empty userId");
  }
  return ctx;
}

/**
 * Forces the tenant owner field to the literal server-derived string,
 * discarding any caller-supplied value (including NoSQL operators like $ne).
 */
function hasForbiddenWhere(node: unknown): boolean {
  if (!node || typeof node !== "object") return false;
  if (Array.isArray(node)) return node.some(hasForbiddenWhere);
  const record = node as Record<string, unknown>;
  if ("$where" in record) return true;
  for (const key of ["$and", "$or", "$nor"]) {
    if (key in record && hasForbiddenWhere(record[key])) return true;
  }
  return false;
}

export function withTenantFilter(
  ctx: TenantContext,
  ownerField: string,
  filter: Record<string, unknown> = {},
): Record<string, unknown> {
  const valid = assertTenantContext(ctx);
  if (typeof filter !== "object" || filter === null || Array.isArray(filter)) {
    throw new TenantContextError("Repository filter must be a plain object");
  }
  // Never allow $where (even nested in $and/$or/$nor) or caller owner override.
  if (hasForbiddenWhere(filter)) {
    throw new TenantContextError("$where operator is forbidden in tenant queries");
  }
  return {
    ...filter,
    [ownerField]: valid.userId,
  };
}

/**
 * Stamps the tenant owner field onto inserted documents, overwriting any
 * client-supplied value for that key.
 */
export function withTenantOwner<T extends Record<string, unknown>>(
  ctx: TenantContext,
  ownerField: string,
  doc: T,
): T {
  const valid = assertTenantContext(ctx);
  return {
    ...doc,
    [ownerField]: valid.userId,
  };
}
