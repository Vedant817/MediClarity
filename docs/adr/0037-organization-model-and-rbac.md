# 0037. Organization model, multi-tenant context, and RBAC policy

- Status: Accepted (schema, authz policy, and personal-org backfill landed; repository/route wiring and org-switcher UI follow in T7.2b/T7.3/T6.7 UI)
- Date: 2026-12-26
- Phase/Task: P7 / T7.1, T7.2 & P6 / T6.7

## Context

MediClarity currently models tenancy around a single Clerk `userId` on every collection (`Report`, `LabResult`, `ApiKey`, `VaultShare`, `AuditLog`, `KeyRing`, `Subscription`). Both upcoming product tracks require explicit organization and sub-profile boundaries:

1. **B2B Lab & Clinic API (P7):** Diagnostic labs and clinics need shared organizations with multiple staff members, scoped roles (`owner`, `admin`, `lab_staff`, `clinician_viewer`, `billing`, `developer`), org-owned API keys/webhooks, and regional/self-hosted processing controls (`region`, `settings.selfHostedOnly`).
2. **Family Profiles / Pro Family (P6 T6.7):** Individual accounts need a personal organization that can hold up to 5 family profiles (`self`, `child`, `parent`, `spouse`, `other`) under `pro_family`, with explicit authorization confirmation (`authorityConfirmedAt`) and DPDP Act Section 9 minor / verifiable parental consent tracking (`isMinor`, `parentalConsentConfirmedAt`).

Non-negotiables and constraints:

- **N6 (Server-derived identity):** `userId`, `orgId`, `role`, and optional `profileId` must be derived server-side from the authenticated session (or verified API key) and validated against database memberships — never trusted from request body, query parameters, or unverified client headers.
- **Database portability & standalone MongoDB:** Models and authz checks must work on standalone MongoDB today (no multi-document transactions required, per ADR-0033) and translate cleanly to PostgreSQL if MediClarity migrates later.
- **DPDP Act readiness:** Minor profiles must be explicitly flagged (`isMinor`) with a verifiable parental consent state (`parentalConsentVerified` derived from `parentalConsentConfirmedAt != null`, ahead of P11 verifiable parental consent flows).
- **Minimal Clerk cost & vendor lock-in (ADR-0028):** Avoid Clerk plan/seat coupling for B2B orgs and custom healthcare roles.

## Decision

1. **Keep Clerk for user authentication (`userId`) and own `Organization`, `Membership`, and `Profile` in our primary database:**
   - **Clerk** remains responsible solely for user authentication and session verification (`auth()`).
   - **`Organization` (`src/models/organization.ts`)** stores tenant metadata: `kind` (`personal` | `family` | `lab` | `clinic`), `name`, `region` (`IN` | `EU` | `US`, default `IN`), `ownerUserId`, `plan` (`free` | `pro` | `pro_family` | `lab`), optional unique sparse `personalForUserId`, and `settings.selfHostedOnly`.
   - **`Membership` (`src/models/membership.ts`)** links `(orgId, userId)` with `role` (`owner` | `admin` | `member` | `lab_staff` | `clinician_viewer` | `billing` | `developer`) and `status` (`active` | `invited` | `revoked`), plus SHA-256 `inviteTokenHash` (raw invite tokens are never stored) and `inviteExpiresAt`.
   - **`Profile` (`src/models/profile.ts`)** models patient/family profiles scoped to `(orgId, ownerUserId)` with `displayName`, optional date-only `dob` (`YYYY-MM-DD`), `sex`, `relation` (`self` | `child` | `parent` | `spouse` | `other`), `isMinor`, `parentalConsentConfirmedAt` (`parentalConsentVerified = parentalConsentConfirmedAt != null`), and `authorityConfirmedAt`. Sensitive PII/PHI fields (`displayName`, `dob`, `sex`) will be envelope-encrypted via repositories in T2.4 (ADR-0034).

2. **Server-derived `TenantContext`:**
   - Define `TenantContext = { userId: string; orgId: string; role: OrgRole; profileId?: string }`.
   - `resolveActiveOrgContext({ userId, requestedOrgId?, memberships })` (`src/lib/authz/tenant.ts`) resolves `orgId` and `role` strictly from verified server-side memberships with `status === "active"`. When `requestedOrgId` (e.g., from an `HttpOnly` active-org cookie) is present, an unowned, `"invited"`, or `"revoked"` membership fails closed with a `403` `TenantAccessError`. When omitted, it falls back to the user's active personal organization membership.
   - `assertProfileInOrg(profile, ctx)` blocks cross-org and cross-profile leakage; `assertFamilyProfileLimit(existingCount, plan)` enforces proposed plan caps (`pro_family`: `<= 5` profiles; `free` / `pro`: `1` self profile; `lab`: `N/A`).

3. **Pure RBAC policy matrix (`src/lib/authz/policy.ts`):**
   - `ROLE_PERMISSIONS` is deeply frozen and explicitly defines every `(OrgRole x OrgAction)` pair across 7 roles and 20 actions, evaluated by pure `can(ctx, action, resource?)` and `assertCan(ctx, action, resource?)`.
   - `clinician_viewer` is strictly read-only (`org:read`, `reports:read`).
   - `billing` is denied all PHI/clinical/profile/developer actions and may only read org metadata and read/manage billing.
   - `developer` manages API keys and webhooks without reading PHI reports, changing org settings/members, managing billing, or erasing the org/account.
   - `lab_staff` may create/read/bulk-upload reports, correct labs, and manage share links, while being denied billing, org mutation, member management, API keys/webhooks, and account erasure.

4. **Idempotent personal-org backfill (`scripts/migrations/20261226-backfill-personal-orgs.ts`):**
   - A dry-run-by-default, batched, idempotent migration backfills one `personal` `Organization`, one `active` `owner` `Membership`, and one `self` `Profile` per unique `userId` discovered across `Report`, `Subscription`, and `UserPreference`.

## Alternatives considered

1. **Clerk Organizations (`@clerk/nextjs` Organizations)** — why not: Couples B2B seat pricing and MAU limits to Clerk billing (ADR-0028), supports a fixed/opinionated role model that still requires mirroring memberships into MongoDB for data-layer joins and API-key tenancy, and increases vendor lock-in for India data-residency or self-hosted deployments.
2. **Better Auth (self-hosted auth + organizations plugin) right now** — why not: Replacing Clerk across middleware, OAuth/OTP sign-in, session management, and existing tests carries high migration blast radius and delays P6/P7 delivery. Owning `Organization`, `Membership`, and `Profile` in our own DB keeps the identity boundary thin (`userId` string) so migrating from Clerk to Better Auth later requires changing only the auth adapter.

## Trade-offs

- **Gained:** Full control over custom clinical/B2B roles, DPDP minor/consent flags, regional/self-hosted org flags, zero Clerk Organization seat costs, trivial future auth-provider migration, and portable Mongo/Postgres data modeling.
- **Given up:** We own invite token lifecycle (`createOrgInviteToken` / `hashOrgInviteToken` / `verifyOrgInviteToken`), org-switcher session/cookie state, and membership management UI instead of using Clerk's pre-built `<OrganizationSwitcher/>`.

## Drawbacks / risks

- **Active-org cookie staleness:** If a user's membership is revoked or downgraded while an active-org cookie still points to that `orgId`, requests must fail closed on every request via DB/cached membership validation (no trusting role claims cached inside a JWT without membership check).
- **Schema backfill sequencing:** Existing collections (`Report`, `LabResult`, `ApiKey`, `VaultShare`, etc.) still query by `userId` until repository/route wiring adds `orgId` filters and backfills `orgId` across tenant collections (T7.1b / T7.3).
- **DPDP verifiable parental consent:** `isMinor` + `parentalConsentConfirmedAt` records confirmation state today, but actual parent-verification workflows (Aadhaar/DigiLocker/guardian attestation) require legal/compliance sign-off in P11 (`HUMAN_ACTIONS`).

## Reversibility (cost to undo)

Low before T7.3 wires `orgId` across every collection; moderate afterward. Because `Organization`, `Membership`, and `Profile` are self-contained collections and `src/lib/authz/*` has zero framework coupling, swapping Clerk for Better Auth later only changes session resolution, while migrating MongoDB to Postgres maps 1:1 to relational tables with foreign keys on `org_id`.

## Follow-ups (tasks/findings created)

- **Request (`docs/security/DATA_INVENTORY.md`):** Register `organizations`, `memberships`, and `profiles` collection paths and erasure mappings.
- **T7.1b / T7.3:** Add `orgId` (and `profileId` where applicable) to tenant-scoped collections, wire `resolveActiveOrgContext` + `assertCan` in repositories/routes, add the Mongoose query-level `orgId` guard, and run the cross-tenant leak suite across `ROUTES.md`.
- **T6.7 UI & T2.4 encryption:** Build the family profile switcher, enforce `assertFamilyProfileLimit` on profile creation, and envelope-encrypt `Profile.{displayName, dob, sex}` in repositories.
- **P11 / `HUMAN_ACTIONS`:** Legal review of family authorization copy and DPDP verifiable parental consent flow for minors.
