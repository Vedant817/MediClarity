# ADR-0024: DPDP data rights, storage encryption, and abuse posture

- Status: Accepted
- Date: 2026-12-13
- Phase/Task: Goal 6/7 (DPDP Data Rights, Payments, Reliability UX & Security)

## Context

Goal 6/7 requires implemented (not merely promised) DPDP-style data
rights: versioned consent, full export, true erasure across DB +
object storage, configurable retention, a tamper-evident audit log
with zero PHI in logs/analytics, encryption at rest for OCR text and
summaries, signed short-lived URLs only, and a decided production
storage path. It also requires abuse hardening decisions (rate
limiting, bot protection, prompt-injection isolation) that must match
what the code actually does — the Privacy page is rewritten from the
implemented behaviour, not aspiration.

## Decisions

1. **Consent ledger, append-only.** Every grant/withdrawal is an
   immutable `ConsentRecord` row (kind, policy version, source,
   timestamp) plus a hash-chained audit event
   (`consent_granted`/`consent_withdrawn`). Current state is the latest
   row per kind; a grant counts only under the _current_ policy version
   (`2026-12-13.v1`), so a policy bump forces re-grant instead of
   silently carrying old consent forward. `essential_processing` is
   non-withdrawable while the account exists (UI locked).

2. **Export is whole-account JSON, audited.** `GET /api/account/export`
   returns reports, labs, corrections, medications, education cards,
   appointments, reminders, brand, sanitized subscription, shares
   (token hashes excluded), conversations, consents, preferences, and
   the caller's own audit chain. Provider customer/subscription ids are
   excluded. Bounded at 1000 reports with an explicit `truncated` flag.
   Every export emits `data_exported`. Human-readable per-report PDFs
   remain the doctor packet; a single all-data PDF is deferred (no
   server-side PDF renderer for arbitrary bundles today).

3. **Erasure order: identity → objects → rows → audit tombstone.**
   Clerk is deleted first: failure aborts with nothing purged
   (retryable); a Clerk 404 is idempotent success. Storage objects are
   then destroyed best-effort (failures counted and surfaced, never
   silent). All user-scoped collections are purged. The user's audit
   scope is deleted and replaced by ONE pseudonymous tombstone scope
   `erasure:<HMAC-SHA256(userId)>` holding `erasure_completed` +
   `account_deleted` events with no raw user id anywhere.
   Trade-off: the per-user hash chain cannot survive erasure (its
   events commit to the actor id), so continuity is preserved at the
   tombstone scope instead (genesis-started, itself chained). Anyone
   verifying chain continuity for a deleted user finds the tombstone
   scope, not a gap in someone else's chain — scopes are independent,
   so no other tenant's verification is affected. Legal-retention
   duties (tax invoices etc.) are unaffected: BillingProfile-less
   invoice snapshots keep only provider ids + amounts under the
   (now-erased) user key and are purged with the account; statutory
   invoice retention is the payment provider's record (HA-010).

4. **Retention is user-configured and swept.** `reportRetentionMonths`
   (null = keep) drives `purgeExpiredReports` (report-date based,
   batched at 500/run, storage destroy best-effort, `retention_purge`
   audit per report) behind fail-closed `POST /api/cron/retention`
   (`x-retention-secret`, mirrors the reminders sweep).

5. **Storage: S3-compatible is the production path; reads are signed.**
   `STORAGE_PROVIDER=s3` (MinIO/SeaweedFS/AWS S3, path-style, AWS SDK v3)
   stores objects privately and hands out 1-hour presigned URLs;
   `signedReadUrl` mints fresh 5-minute URLs on demand (used by the
   owner-only PDF proxy). Cloudinary remains the transitional default
   (HA-012 owns the deployment swap); its objects were uploaded
   unsigned, so browser reads go through the authenticated proxy
   route (server-side fetch) rather than relying on vendor CORS.
   New rows persist `storageId`; legacy rows resolve ids from the
   stored URL best-effort. Trade-off: until HA-012 lands, production
   PHI files sit on Cloudinary secure URLs (unguessable, not expiring)
   — accepted transitional risk, explicitly inventoried.

6. **Encryption at rest: provider-side, not field-level (for now).**
   OCR text and summaries are NOT field-encrypted in Mongo today.
   Rationale: transparent field encryption (setter/getter) breaks
   `lean()` projections, text search, and every raw query path, and
   key management (per-tenant DEKs + KEK rotation) is its own project.
   The shipped posture is: TLS everywhere in transit, provider-side
   encryption at rest as a _deployment requirement_ (Atlas volume
   encryption / MinIO SSE / S3 SSE — verified at deploy time, recorded
   in HUMAN_ACTIONS), signed short-lived URLs, zero-PHI logging
   (scrubbed error tracking, hashed IPs). Trigger to revisit: a
   deployment requirement for customer-held keys, or a compliance
   finding against provider-side-only. This is a recorded limitation,
   not a claim: if the deployment uses an unencrypted store, the
   Privacy page statement does not hold and must be corrected.
   Verification is tracked as HA-015 (operator confirms SSE/volume
   encryption on the production store + Clerk bot-protection settings).

7. **Offline/PWA: shell only, never PHI.** The service worker caches
   static assets and the `/offline` page; `/api/*` is never
   intercepted or cached. Caching past reports on-device would put
   PHI at rest in browser storage beyond our deletion reach (erasure
   could not purge a device cache we do not control), so read-only
   offline report cache is deferred until an encrypted Cache Storage
   design with erasure propagation exists.

8. **Abuse posture.** In-memory token buckets per user on ingest
   (20/min), export (5/min), deletion (3/min) — per-instance by
   design (single-server topology); durable backstops are monthly
   quotas and the session cap. Bot protection on signup is Clerk's
   hosted feature (dashboard configuration, HA-010-era ops), not
   app code; all mutation routes still require Clerk session and
   derive identity server-side. Prompt injection: document text is
   framed as untrusted data in extraction/summary prompts and the
   summary faithfulness guard rejects instruction-shaped output;
   uploaded files are validated (magic bytes, size), EXIF-stripped,
   and never executed.

## Consequences

- Data-rights endpoints are callable and tested end-to-end (consent
  ledger + audit chain, export isolation, deletion purge + tombstone,
  retention sweep) — see tests/integration/consent-retention.test.mjs
  and data-rights.test.mjs.
- The Privacy page is maintained to match implemented behaviour (signed
  URLs only on the S3 path, conditional encryption wording, honest
  voice-retention limits); any deployment
  deviation (unencrypted store, Cloudinary without proxy) must update
  it via ADR amendment.
- Open follow-ups: field-level encryption trigger (decision 6),
  encrypted offline cache (decision 7), Cloudinary signed delivery
  or completed HA-012 swap, distributed rate limiting if horizontal
  scaling lands.
