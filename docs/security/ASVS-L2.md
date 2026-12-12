# OWASP ASVS Level 2 checklist (Suite 8, Goal 4/7)

Chapter-level mapping with evidence. Status values: **Implemented**
(code + test/CI evidence), **Partial** (mechanism exists, coverage or
hardening incomplete), **Gap** (recorded, owned). This is a living
checklist, reviewed with each release; it does not claim certification.

| ASVS chapter                | Status      | Evidence / notes                                                                                                                                                                                                                                                     |
| --------------------------- | ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| V1 Architecture, design     | Partial     | Threat boundaries in DATA_FLOW_POLICY.md; deterministic safety gates (no-diagnosis architecture). No formal threat model document per feature yet.                                                                                                                   |
| V2 Authentication           | Implemented | Clerk (hosted IdP); identity derived server-side only (`auth()`), client-supplied userId/orgId/role banned by static test (`tests/identity-safety.test.mjs`). MFA/passkeys via Clerk config (deployment setting, HA).                                                |
| V3 Session management       | Implemented | Clerk sessions; voice capability tokens HMAC-SHA256 + timingSafeEqual (`bench:voice-auth`: 0% forged accepted).                                                                                                                                                      |
| V4 Access control           | Implemented | Tenant-isolation matrix `tests/integration/tenant-isolation.test.mjs`: cross-user 404s + list scoping + unauthenticated sweep over all 45 API routes (4 harness-import skips documented; static auth-presence test still covers them). Lab API keys scoped per user. |
| V5 Input validation         | Implemented | Zod schemas on routes; upload validation (MIME allowlist + magic bytes + 15 MB cap, `upload-security.ts`); malicious-file bench `tests/benchmarks/benchmark-malicious.mjs` (zip/polyglot/JS-PDF/oversized all handled inertly).                                      |
| V6 Cryptography             | Partial     | TLS from hosting platform; audit hash-chain; HMAC tokens; secrets via env only. Password hashing delegated to Clerk. Field-level PHI encryption at rest: deployment-dependent (target S3 envelope encryption, ADR stack) — **gap until HA-012**.                     |
| V7 Error handling & logging | Implemented | Central error tracking with scrubbing (`errorClassOf` never forwards raw messages); append-only hash-chained audit log with WORM head design; PHI redaction in logs.                                                                                                 |
| V8 Data protection          | Partial     | EXIF/GPS stripped at ingest (`stripImageMetadata`, sharp re-encode — Suite 8 bench); share links expiring + scoped projections; backups/restore drills (ADR stack, deployment-gated). Retention/erasure runbooks: **partial**.                                       |
| V9 Communication security   | Partial     | HSTS + security headers in middleware response (observed in prod headers); TLS termination is host configuration.                                                                                                                                                    |
| V10 Malicious code          | Implemented | `npm audit` production gate (--omit=dev --audit-level=high) in CI; gitleaks secret scan in CI + pre-commit; dependency lockfile integrity via `npm ci`.                                                                                                              |
| V11 Business logic          | Implemented | Paywall quotas server-side (402 before listing), monotonic subscription sync (18/24 wrong-order deliveries guarded), rate limiting token bucket (Suite 7 fault evidence).                                                                                            |
| V12 Files & resources       | Implemented | Upload caps, magic-byte validation, EXIF strip, owned-URL assertion for stored documents (Cloudinary URL allowlist in `upload-security.ts`); zip/polyglot/JS-PDF inertness bench.                                                                                    |
| V13 API security            | Implemented | Per-route auth or capability credential (matrix above); Lab API keys hashed at rest with token-bucket rate limits; health endpoint secret-gated with timingSafeEqual.                                                                                                |
| V14 Configuration           | Implemented | Single validated env module (`src/lib/env.ts`) + boot gate refusing incomplete production config; no-stray-env test repo-wide; secrets never committed (gitleaks).                                                                                                   |

## Scanners

| Scanner                 | Status                                                                                                                                                                                                                                                                                                            |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| gitleaks                | CI `secrets` job + pre-commit gate. Active.                                                                                                                                                                                                                                                                       |
| npm audit (prod, high+) | CI `audit` job. Active (0 findings at last run).                                                                                                                                                                                                                                                                  |
| Semgrep                 | Ran 2026-12-13 (`uvx semgrep scan --config auto src`): **3 findings**, all `detect-non-literal-regexp` audit-class (critical-values.ts:124, medication-interactions.ts:65, redact.ts:177) - dynamic RegExp over escaped/non-user-controlled fragments; triage recorded, CI adoption as advisory job is follow-up. |
| OWASP ZAP baseline      | Gap: no ZAP in this environment (Java/Docker service). Recorded follow-up: run `zaproxy/zap-stable` baseline against a deployed staging URL (needs HA deployment), not against localhost dev.                                                                                                                     |

## Known gaps (owned)

1. Field-level PHI encryption at rest until durable store lands (HA-012).
2. Semgrep CI adoption (advisory) + ZAP baseline against staging (above).
3. MFA enforcement is Clerk dashboard configuration (verify at launch checklist, HA-006 secrets rotation window).
4. Decompression-bomb PDFs (crafted huge embedded images): parser caps pages (50) and chars/page; memory-bound behavior under adversarial PDFs is measured only by fixture rejection paths, not load-tested.
