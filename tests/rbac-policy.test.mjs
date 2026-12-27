// P7 T7.1, T7.2 & P6 T6.7 — Exhaustive RBAC matrix, tenant isolation, family profile limits,
// invite token hashing/verification, and personal-org backfill dry-run/idempotency tests.
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  ForbiddenError,
  ORG_ACTIONS,
  ORG_ROLES,
  ROLE_PERMISSIONS,
  assertCan,
  can,
} from "../src/lib/authz/policy.ts";
import {
  FamilyProfileLimitError,
  TenantAccessError,
  assertFamilyProfileLimit,
  assertProfileInOrg,
  resolveActiveOrgContext,
} from "../src/lib/authz/tenant.ts";
import {
  createOrgInviteToken,
  hashOrgInviteToken,
  isValidOrgInviteToken,
  verifyOrgInviteToken,
} from "../src/lib/authz/invite.ts";
import {
  backfillPersonalOrgs,
  parseBackfillArgs,
  redactMongoUri,
} from "../scripts/migrations/20261226-backfill-personal-orgs.ts";

const EXPECTED_MATRIX = {
  owner: new Set(ORG_ACTIONS),
  admin: new Set([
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
  member: new Set([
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
  lab_staff: new Set([
    "org:read",
    "reports:create",
    "reports:read",
    "labs:correct",
    "shares:create",
    "shares:revoke",
    "bulk:upload",
  ]),
  clinician_viewer: new Set(["org:read", "reports:read"]),
  billing: new Set(["org:read", "billing:read", "billing:manage"]),
  developer: new Set(["org:read", "apikeys:manage", "webhooks:manage"]),
};

test("RBAC matrix covers every (role x action) pair and is deeply frozen", () => {
  assert.equal(Object.isFrozen(ROLE_PERMISSIONS), true);
  assert.deepEqual(Object.keys(ROLE_PERMISSIONS).sort(), [...ORG_ROLES].sort());

  for (const role of ORG_ROLES) {
    assert.equal(Object.isFrozen(ROLE_PERMISSIONS[role]), true, `row for ${role} must be frozen`);
    assert.deepEqual(Object.keys(ROLE_PERMISSIONS[role]).sort(), [...ORG_ACTIONS].sort());

    const ctx = { userId: "user_1", orgId: "org_1", role };
    for (const action of ORG_ACTIONS) {
      const expected = EXPECTED_MATRIX[role].has(action);
      assert.equal(
        ROLE_PERMISSIONS[role][action],
        expected,
        `matrix mismatch for (${role}, ${action})`,
      );
      assert.equal(can(ctx, action), expected, `can() mismatch for (${role}, ${action})`);
      if (expected) {
        assert.doesNotThrow(() => assertCan(ctx, action));
      } else {
        assert.throws(
          () => assertCan(ctx, action),
          (err) =>
            err instanceof ForbiddenError &&
            err.code === "FORBIDDEN" &&
            err.statusCode === 403 &&
            err.action === action &&
            err.role === role,
        );
      }
    }
  }

  assert.throws(() => {
    ROLE_PERMISSIONS.clinician_viewer["reports:delete"] = true;
  }, TypeError);
});

test("RBAC role invariants: clinician_viewer, billing, developer, lab_staff, and owner guards", () => {
  const viewer = { userId: "u_v", orgId: "org_1", role: "clinician_viewer" };
  assert.equal(can(viewer, "org:read"), true);
  assert.equal(can(viewer, "reports:read"), true);
  for (const mutating of [
    "org:update",
    "members:invite",
    "members:remove",
    "members:change_role",
    "profiles:manage",
    "reports:create",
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
  ]) {
    assert.equal(can(viewer, mutating), false, `clinician_viewer must not ${mutating}`);
  }

  const billing = { userId: "u_b", orgId: "org_1", role: "billing" };
  assert.equal(can(billing, "billing:read"), true);
  assert.equal(can(billing, "billing:manage"), true);
  for (const phiAction of [
    "reports:read",
    "reports:create",
    "reports:delete",
    "labs:correct",
    "profiles:manage",
    "shares:create",
    "bulk:upload",
    "export:data",
  ]) {
    assert.equal(can(billing, phiAction), false, `billing must be denied PHI action ${phiAction}`);
  }

  const dev = { userId: "u_d", orgId: "org_1", role: "developer" };
  assert.equal(can(dev, "apikeys:manage"), true);
  assert.equal(can(dev, "webhooks:manage"), true);
  assert.equal(can(dev, "org:update"), false);
  assert.equal(can(dev, "account:erase"), false);
  assert.equal(can(dev, "reports:read"), false);
  assert.equal(can(dev, "billing:manage"), false);

  const labStaff = { userId: "u_l", orgId: "org_1", role: "lab_staff" };
  assert.equal(can(labStaff, "bulk:upload"), true);
  assert.equal(can(labStaff, "reports:read"), true);
  assert.equal(can(labStaff, "reports:create"), true);
  assert.equal(can(labStaff, "labs:correct"), true);
  assert.equal(can(labStaff, "billing:read"), false);
  assert.equal(can(labStaff, "billing:manage"), false);
  assert.equal(can(labStaff, "account:erase"), false);
  assert.equal(can(labStaff, "org:update"), false);

  // Admin cannot remove or change the role of an owner
  const admin = { userId: "u_a", orgId: "org_1", role: "admin" };
  assert.equal(can(admin, "members:remove", { orgId: "org_1", targetRole: "member" }), true);
  assert.equal(can(admin, "members:remove", { orgId: "org_1", targetRole: "owner" }), false);
  assert.equal(can(admin, "members:change_role", { orgId: "org_1", targetRole: "owner" }), false);

  // Cross-org and cross-profile resource checks fail closed
  const owner = { userId: "u_o", orgId: "org_1", role: "owner", profileId: "prof_1" };
  assert.equal(can(owner, "reports:read", { orgId: "org_2" }), false);
  assert.equal(can(owner, "reports:read", { orgId: "org_1", profileId: "prof_2" }), false);
  assert.equal(can(owner, "reports:read", { orgId: "org_1", profileId: "prof_1" }), true);

  // Invalid context fails closed
  assert.equal(can(null, "org:read"), false);
  assert.equal(can({ userId: "", orgId: "org_1", role: "owner" }, "org:read"), false);
  assert.equal(can({ userId: "u_1", orgId: "  ", role: "owner" }, "org:read"), false);
  assert.equal(can({ userId: "u_1", orgId: "org_1", role: "superuser" }, "org:read"), false);
});

test("resolveActiveOrgContext derives active org server-side and rejects unowned/revoked orgs (N6)", () => {
  const memberships = [
    {
      orgId: "org_personal_u1",
      userId: "u1",
      role: "owner",
      status: "active",
      orgKind: "personal",
      personalForUserId: "u1",
    },
    {
      orgId: "org_lab_active",
      userId: "u1",
      role: "lab_staff",
      status: "active",
      orgKind: "lab",
    },
    {
      orgId: "org_lab_revoked",
      userId: "u1",
      role: "admin",
      status: "revoked",
      orgKind: "lab",
    },
    {
      orgId: "org_lab_invited",
      userId: "u1",
      role: "member",
      status: "invited",
      orgKind: "clinic",
    },
    {
      orgId: "org_other_user",
      userId: "u2",
      role: "owner",
      status: "active",
      orgKind: "personal",
      personalForUserId: "u2",
    },
  ];

  // Omitted requestedOrgId -> falls back to personal org
  assert.deepEqual(resolveActiveOrgContext({ userId: "u1", memberships }), {
    userId: "u1",
    orgId: "org_personal_u1",
    role: "owner",
  });

  // Explicit active requestedOrgId -> succeeds with that org's role
  assert.deepEqual(
    resolveActiveOrgContext({ userId: "u1", requestedOrgId: "org_lab_active", memberships }),
    { userId: "u1", orgId: "org_lab_active", role: "lab_staff" },
  );

  // Unowned, nonexistent, revoked, or invited requestedOrgId -> fails closed
  for (const badOrgId of [
    "org_other_user",
    "org_does_not_exist",
    "org_lab_revoked",
    "org_lab_invited",
  ]) {
    assert.throws(
      () => resolveActiveOrgContext({ userId: "u1", requestedOrgId: badOrgId, memberships }),
      (err) =>
        err instanceof TenantAccessError &&
        err.code === "ORG_ACCESS_DENIED" &&
        err.statusCode === 403,
    );
  }

  // Revoked personal org with omitted requestedOrgId fails closed (even if another org is active)
  assert.throws(
    () =>
      resolveActiveOrgContext({
        userId: "u1",
        memberships: [
          {
            orgId: "org_personal_u1",
            userId: "u1",
            role: "owner",
            status: "revoked",
            orgKind: "personal",
          },
          { orgId: "org_lab_active", userId: "u1", role: "lab_staff", status: "active" },
        ],
      }),
    (err) => err instanceof TenantAccessError && err.code === "NO_ACTIVE_PERSONAL_ORG",
  );

  // Missing userId fails closed
  assert.throws(
    () => resolveActiveOrgContext({ userId: "   ", memberships }),
    (err) =>
      err instanceof TenantAccessError && err.code === "UNAUTHENTICATED" && err.statusCode === 401,
  );
});

test("assertProfileInOrg blocks cross-org and cross-profile leakage", () => {
  const ctxNoProfile = { userId: "u1", orgId: "org_1", role: "member" };
  const ctxWithProfile = { userId: "u1", orgId: "org_1", role: "member", profileId: "prof_a" };

  assert.doesNotThrow(() =>
    assertProfileInOrg({ _id: "prof_a", orgId: "org_1", ownerUserId: "u1" }, ctxNoProfile),
  );
  assert.doesNotThrow(() =>
    assertProfileInOrg({ _id: "prof_a", orgId: "org_1", ownerUserId: "u1" }, ctxWithProfile),
  );

  // Cross-org leakage
  assert.throws(
    () => assertProfileInOrg({ _id: "prof_a", orgId: "org_2", ownerUserId: "u1" }, ctxNoProfile),
    (err) => err instanceof TenantAccessError && err.code === "PROFILE_ORG_MISMATCH",
  );

  // Cross-profile leakage when ctx.profileId is bound
  assert.throws(
    () => assertProfileInOrg({ _id: "prof_b", orgId: "org_1", ownerUserId: "u1" }, ctxWithProfile),
    (err) => err instanceof TenantAccessError && err.code === "PROFILE_SCOPE_MISMATCH",
  );
});

test("assertFamilyProfileLimit enforces plan caps (pro_family <= 5, free/pro = 1, lab = N/A)", () => {
  for (let count = 0; count < 5; count += 1) {
    assert.doesNotThrow(() => assertFamilyProfileLimit(count, "pro_family"));
  }
  assert.throws(
    () => assertFamilyProfileLimit(5, "pro_family"),
    (err) =>
      err instanceof FamilyProfileLimitError &&
      err.code === "PROFILE_LIMIT_REACHED" &&
      err.limit === 5,
  );

  for (const singlePlan of ["free", "pro"]) {
    assert.doesNotThrow(() => assertFamilyProfileLimit(0, singlePlan));
    assert.throws(
      () => assertFamilyProfileLimit(1, singlePlan),
      (err) =>
        err instanceof FamilyProfileLimitError &&
        err.code === "PROFILE_LIMIT_REACHED" &&
        err.limit === 1,
    );
  }

  assert.throws(
    () => assertFamilyProfileLimit(0, "lab"),
    (err) =>
      err instanceof FamilyProfileLimitError &&
      err.code === "FAMILY_PROFILES_NOT_SUPPORTED" &&
      err.limit === 0,
  );

  assert.throws(() => assertFamilyProfileLimit(-1, "pro_family"), RangeError);
  assert.throws(() => assertFamilyProfileLimit(1.5, "pro_family"), RangeError);
});

test("org invite tokens hash to SHA-256 hex and verify in constant time", () => {
  const now = new Date("2026-12-26T00:00:00.000Z");
  const { token, tokenHash, expiresAt } = createOrgInviteToken({ now });

  assert.equal(isValidOrgInviteToken(token), true);
  assert.equal(token.length, 43);
  assert.match(tokenHash, /^[0-9a-f]{64}$/);
  assert.notEqual(token, tokenHash);
  assert.equal(hashOrgInviteToken(token), tokenHash);
  assert.equal(expiresAt.getTime() > now.getTime(), true);

  // Valid token before expiry
  assert.equal(
    verifyOrgInviteToken(token, tokenHash, {
      expiresAt,
      now: new Date("2026-12-27T00:00:00.000Z"),
    }),
    true,
  );

  // Expired token fails closed
  assert.equal(
    verifyOrgInviteToken(token, tokenHash, {
      expiresAt,
      now: new Date(expiresAt.getTime() + 1),
    }),
    false,
  );

  // Tampered token (single character changed) fails
  const flippedChar = token[0] === "A" ? "B" : "A";
  const tamperedToken = flippedChar + token.slice(1);
  assert.equal(verifyOrgInviteToken(tamperedToken, tokenHash), false);

  // Malformed token / malformed hash fail closed
  assert.equal(verifyOrgInviteToken("short-token", tokenHash), false);
  assert.equal(verifyOrgInviteToken(token, "not-a-sha256-hex"), false);
});

function createInMemoryCursor(docs) {
  return {
    find(query) {
      let rows = docs.filter((doc) => {
        if (query._id && typeof query._id === "object" && "$gt" in query._id) {
          return String(doc._id) > String(query._id.$gt);
        }
        return true;
      });
      return {
        sort() {
          rows = [...rows].sort((a, b) => String(a._id).localeCompare(String(b._id)));
          return {
            limit(n) {
              rows = rows.slice(0, n);
              return {
                select() {
                  return {
                    async lean() {
                      return rows;
                    },
                  };
                },
              };
            },
          };
        },
      };
    },
  };
}

function createInMemoryBackfillStore() {
  const orgs = new Map();
  const memberships = new Map();
  const profiles = new Map();
  let seq = 1;

  return {
    orgs,
    memberships,
    profiles,
    store: {
      async findPersonalOrgsByUserIds(userIds) {
        return userIds
          .filter((id) => orgs.has(id))
          .map((id) => ({ _id: orgs.get(id)._id, personalForUserId: id }));
      },
      async upsertPersonalOrg(seed) {
        const existing = orgs.get(seed.personalForUserId);
        if (existing) return { _id: existing._id, created: false };
        const _id = `org_${seq++}`;
        orgs.set(seed.personalForUserId, { _id, ...seed });
        return { _id, created: true };
      },
      async findMembershipsByOrgUserPairs(pairs) {
        return pairs
          .filter((p) => memberships.has(`${p.orgId}:${p.userId}`))
          .map((p) => ({ orgId: p.orgId, userId: p.userId }));
      },
      async upsertOwnerMembership(seed) {
        const key = `${seed.orgId}:${seed.userId}`;
        if (memberships.has(key)) return { created: false };
        memberships.set(key, seed);
        return { created: true };
      },
      async findSelfProfilesByOrgUserPairs(pairs) {
        return pairs
          .filter((p) => profiles.has(`${p.orgId}:${p.userId}`))
          .map((p) => ({ orgId: p.orgId, ownerUserId: p.userId }));
      },
      async upsertSelfProfile(seed) {
        const key = `${seed.orgId}:${seed.ownerUserId}`;
        if (profiles.has(key)) return { created: false };
        profiles.set(key, seed);
        return { created: true };
      },
    },
  };
}

test("personal org backfill: dry-run default, multi-collection dedup, idempotent apply, zero userId/email output", async () => {
  assert.deepEqual(parseBackfillArgs([]), {
    apply: false,
    batchSize: 100,
    limit: 0,
    allowNonLocal: false,
  });
  assert.deepEqual(parseBackfillArgs(["--apply", "--batch-size", "25", "--limit", "5"]), {
    apply: true,
    batchSize: 25,
    limit: 5,
    allowNonLocal: false,
  });
  assert.equal(
    redactMongoUri("mongodb://admin:supersecret@db.internal:27017/mediclarity"),
    "mongodb://***@db.internal:27017/mediclarity",
  );

  const sources = {
    subscriptionModel: createInMemoryCursor([
      { _id: "01", userId: "user_secret_alpha", plan: "pro", status: "active" },
      { _id: "02", userId: "user_secret_beta", plan: "pro", status: "canceled" },
    ]),
    reportModel: createInMemoryCursor([
      { _id: "03", userId: "user_secret_alpha" },
      { _id: "04", userId: "user_secret_gamma" },
    ]),
    userPreferenceModel: createInMemoryCursor([
      { _id: "05", userId: "user_secret_beta" },
      { _id: "06", userId: "user_secret_delta" },
    ]),
  };

  const mem = createInMemoryBackfillStore();

  // 1) Dry-run reports counts only and performs zero writes
  const dryReport = await backfillPersonalOrgs({
    apply: false,
    batchSize: 2,
    databaseLabel: "mongodb://***@127.0.0.1/mediclarity",
    sources,
    store: mem.store,
  });

  assert.equal(dryReport.mode, "dry-run");
  assert.equal(dryReport.uniqueUsersSeen, 4);
  assert.equal(dryReport.wouldCreateOrgs, 4);
  assert.equal(dryReport.wouldCreateMemberships, 4);
  assert.equal(dryReport.wouldCreateProfiles, 4);
  assert.equal(dryReport.orgsCreated, 0);
  assert.equal(mem.orgs.size, 0);
  assert.equal(mem.memberships.size, 0);
  assert.equal(mem.profiles.size, 0);

  const dryJson = JSON.stringify(dryReport);
  for (const leaked of [
    "user_secret_alpha",
    "user_secret_beta",
    "user_secret_gamma",
    "user_secret_delta",
  ]) {
    assert.equal(dryJson.includes(leaked), false);
  }

  // 2) Apply creates 4 personal orgs, 4 owner memberships, 4 self profiles
  const applyReport = await backfillPersonalOrgs({
    apply: true,
    batchSize: 2,
    databaseLabel: "mongodb://***@127.0.0.1/mediclarity",
    sources,
    store: mem.store,
  });

  assert.equal(applyReport.mode, "apply");
  assert.equal(applyReport.uniqueUsersSeen, 4);
  assert.equal(applyReport.orgsCreated, 4);
  assert.equal(applyReport.membershipsCreated, 4);
  assert.equal(applyReport.profilesCreated, 4);
  assert.equal(mem.orgs.get("user_secret_alpha").plan, "pro");
  assert.equal(mem.orgs.get("user_secret_beta").plan, "free");
  assert.equal(mem.orgs.get("user_secret_gamma").region, "IN");

  // 3) Re-running apply is idempotent (0 new creations)
  const rerunReport = await backfillPersonalOrgs({
    apply: true,
    batchSize: 2,
    databaseLabel: "mongodb://***@127.0.0.1/mediclarity",
    sources,
    store: mem.store,
  });

  assert.equal(rerunReport.uniqueUsersSeen, 4);
  assert.equal(rerunReport.orgsExisting, 4);
  assert.equal(rerunReport.orgsCreated, 0);
  assert.equal(rerunReport.membershipsCreated, 0);
  assert.equal(rerunReport.profilesCreated, 0);

  // 4) Dry-run after apply also shows 0 pending creations
  const postDryReport = await backfillPersonalOrgs({
    apply: false,
    batchSize: 2,
    databaseLabel: "mongodb://***@127.0.0.1/mediclarity",
    sources,
    store: mem.store,
  });
  assert.equal(postDryReport.orgsExisting, 4);
  assert.equal(postDryReport.wouldCreateOrgs, 0);
  assert.equal(postDryReport.wouldCreateMemberships, 0);
  assert.equal(postDryReport.wouldCreateProfiles, 0);
});
