# ADR-0025: Lab API async jobs, sandbox keys, signed webhooks

- Status: Accepted
- Date: 2026-12-13
- Phase/Task: Goal 7/7 (Lab API production-grade)

## Context

The Lab API shipped as a single synchronous endpoint
(`POST /api/v1/structure`): API-key auth, per-key token-bucket +
monthly quota metering, Stripe usage metering, and an
Idempotency-Key-derived usage event id. Production-grade needs async
processing for large/slow documents, signed outbound webhooks,
retry-safe creation, a sandbox for integrators, a published
contract (OpenAPI 3.1), and transparent per-report pricing.

## Decisions

1. **Async jobs share the sync pipeline.** `POST /api/v1/jobs` creates
   an `ApiJob` and processes it via `after()` using the same
   `structureDocumentBytes` pipeline as the sync route (fetch →
   validate → OCR → extract → normalize → summary). One pipeline, two
   tempos: sync latency vs queued durability. Poll
   `GET /api/v1/jobs/{id}` (scoped to the caller's API key) for status
   and result. Processing failures are stored (`failed` + coded error)
   rather than lost.

2. **Idempotency-Key makes creation retry-safe.** Unique index on
   `(apiKeyId, idempotencyKey)` (sparse); replay returns the existing
   job with `created: false` and does not re-meter. Stripe usage
   metering seeds its event id from the same key, so a retried create
   cannot double-bill.

3. **Signed webhooks with a one-time secret.** Jobs may carry a
   `callbackUrl` (HTTPS, public-address validated at creation).
   At creation the caller receives a per-job signing secret once; only
   its SHA-256 hash is stored. Deliveries are
   `HMAC-SHA256(secret, timestamp.body)` in
   `X-MediClarity-Signature: sha256=…` with 3 attempts (0s/1s/3s
   backoff) and `callbackAttempts` recorded on the job. Trade-off: the
   plaintext secret exists only in the creating request's memory for
   the immediate `after()` delivery — a process restart between create
   and process strands the callback (result remains pollable; the
   secret cannot be re-derived from its hash). Accepted for v1;
   encrypted-at-rest secrets are the follow-up if operators need
   restart-durable delivery.

4. **Sandbox keys (`mc_sandbox_…`) are free and synthetic.** They
   authenticate but skip rate bucket, monthly quota, Stripe metering,
   subscription checks, AI budget, and consent gates — because they
   make no provider calls. Responses are deterministic demo rows
   flagged `synthetic: true`. Sandbox exists so integrators can build
   against the exact response shape before provisioning live keys in
   staging (HA-010).

5. **OpenAPI 3.1 is hand-built and test-pinned.** `GET
/api/v1/openapi.json` serves the spec; `/api/docs` renders the
   human contract (auth, sandbox, pricing from the product catalog,
   webhook verification). A test asserts every documented path exists
   as a route file, so the spec cannot drift silently from the router.

6. **FHIR stance: Observation-shaped JSON in-band, no FHIR server.**
   Responses carry FHIR Observation resources built by the existing
   in-house builder (curated LOINC or local codes + provenance
   extension). Hosting a FHIR server (Medplum/HAPI) is out of scope
   until a contract requires server-side persistence/search —
   revisit trigger: a customer contract demanding FHIR server
   endpoints. Billing remains provider-metered per report (catalog
   usage price), published on the docs page.

## Consequences

- Integrators get retry-safe creation, pollable results, and
  verifiable webhooks without new infrastructure.
- Job processing is single-instance `after()` work: no queue durability
  across restarts (documented limitation; a real queue is the same
  migration as ADR-0023 background processing triggers).
- Sandbox responses are synthetic by construction and flagged as such
  in-band; they must never be presented as real clinical data.
