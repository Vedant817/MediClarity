# ADR-0041: Admin Access Policy — No Impersonation, Fail-Closed Audit

- **Status:** Accepted
- **Date:** 2026-12-26
- **Refs:** T11.7, `src/app/api/admin/overview/route.ts`, `src/app/api/admin/feedback/route.ts`

## Context

Admin operators need visibility into aggregate operational health (report counts, webhook deduplication failures, upload session backlog, and user-submitted feedback reports) without ever viewing patient lab documents or assuming a user's session.

## Decision

1. **No user impersonation:** MediClarity does **not** implement "login as user" or admin session impersonation. All patient-record routes derive identity strictly from the caller's own verified Clerk session (`auth()`).
2. **Minimum necessary admin surface:** `ADMIN_USER_IDS` allowlists operator IDs server-side; `/api/admin/overview` exposes aggregate counts only, and `/api/admin/feedback` exposes user-submitted feedback records only.
3. **Fail-closed audit logging:** Implemented in commit `1e32f3e` — both `/api/admin/overview` and `/api/admin/feedback` now return HTTP `503` if writing the `admin_access` event to the hash-chained audit log fails, rather than swallowing the error.
4. **MFA step-up requirement (operational):** Operators in `ADMIN_USER_IDS` must enforce MFA in the Clerk dashboard (`HA-015`).

## Consequences

- Compromised or misconfigured audit storage pauses admin reads immediately instead of permitting unaudited access.
- Support debugging of individual patient records requires explicit user-initiated share links or user-supplied exports rather than unilateral admin reads.
