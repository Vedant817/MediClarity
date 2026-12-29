# Data flow policy v0 (T0.10 / T0.11)

Scope: states which processor may receive which data class _now_, versus the target state. As of 2026-12-29 (`ADR-0046`), Ollama has been removed from runtime, dependencies, and config; the LLM default is **self-hosted OpenAI-compatible gateway (`AI_PROVIDER=gateway`)**. `Groq` is refused in production unless both `ADR-0045` pre-release opt-in flags are set (automatic in-memory PII scrubbing enabled). `Workers AI` (voice STT/TTS), `Mistral OCR`, and `Cloudinary` remain **transitional** until gaps C/HA-012 land.

## Data classes (from `docs/security` invariants and the playbook §1)

- **D0** — non-sensitive: marketing text, plan names, public docs.
- **D1** — authentication/identity per Clerk tokens; no PHI.
- **D2** — structured health data: lab results, values, units, ranges, identifiers of source lab, provider links.
- **D3** — source documents: the original PDF/image of a lab report.
- **D4** — free-text patient contact: message bodies, triage free-text, symptom text (potentially sensitive).
- **D5** — audit trails: hash-chained append-only log of actions (identity + event, must be non-erasable, never decrypted in a way that leaks payload).

## Now vs Target

| Processor                                       | Now                                                                                                                                                                                                                      | Target (P2/P3)                                                        | Data class allowed NOW                                 |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------- | ------------------------------------------------------ |
| Clerk                                           | live auth                                                                                                                                                                                                                | same                                                                  | D1 only                                                |
| MongoDB (`mongod`, single instance now)         | unsafe: single DB, app-side filters (`userId`)                                                                                                                                                                           | RLS-aware, encrypted at column/field level, per-tenant DEK            | D2/D4/D5                                               |
| Cloudinary (transitional)                       | hosts D3 uploads                                                                                                                                                                                                         | replaced by S3-compatible India-region with envelope encryption + KMS | D3 today                                               |
| Mistral OCR (transitional)                      | processes D3 PDFs/images                                                                                                                                                                                                 | self-hosted OCR behind gateway, no egress of D3                       | D3 today                                               |
| Self-hosted OpenAI-compatible gateway (default) | LLM tasks on PHI paths (extract/summary/chat/triage/…)                                                                                                                                                                   | same, behind vLLM/LiteLLM at scale                                    | D2/D4 — HTTPS or private cluster/loopback host in prod |
| Groq LLM (hosted, opt-in only)                  | refused in production unless both `ALLOW_HOSTED_PHI_LLM=true` and `PRE_RELEASE_ALLOW_HOSTED_LLM=true` with `GROQ_API_KEY`/`GROQ_MODEL` (ADR-0045 automatic PII scrubbing); non-prod requires `ALLOW_HOSTED_PHI_LLM=true` | removed from PHI paths                                                | D0 synthetic/staging; limited pre-release per ADR-0045 |
| Workers AI (LLM + STT, voice)                   | STT + LLM on voice input; prompt injection surface                                                                                                                                                                       | sandboxed, no retention; sensitive transcript handling via policy     | D4 (transient)                                         |
| Stripe                                          | billing only                                                                                                                                                                                                             | same                                                                  | D1 only — reads no PHI                                 |
| Cloudflare Voice infra                          | transport                                                                                                                                                                                                                | same                                                                  | D1 transport only                                      |
| OpenTelemetry collector (self-hosted, local)    | traces/metrics metadata only (P5)                                                                                                                                                                                        | same                                                                  | D0 only — no content                                   |
| Sentry / GlitchTip (error tracking)             | scrubbed error events (P5)                                                                                                                                                                                               | same                                                                  | D0 only — no user, no request data                     |
| PostHog (product analytics)                     | allowlisted events, hashed person id (P5)                                                                                                                                                                                | same                                                                  | D0 only                                                |
| pino structured logs                            | local stdout, no external shipper (P5)                                                                                                                                                                                   | same                                                                  | D0 only — redacted                                     |
| Patient-facing outputs (PDF, WhatsApp, email)   | only safety disclaimers (no 112 yet on docs/email)                                                                                                                                                                       | same content + 112 + non-diagnostic copy                              | D2/D4 summary (redacted)                               |

## Per-feature data flow (2026-12-11, gap B)

Every patient-data feature and its default processor. "Egress" means PHI
(D2–D4) leaves the machine running MediClarity.

| Feature                                                              | Default processor                                                                                                                                                                                                             | PHI egress by default         |
| -------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------- |
| PDF text layer                                                       | in-house pdf.js extraction, on-box                                                                                                                                                                                            | none                          |
| OCR (scanned/photo)                                                  | Mistral OCR (vendor, transitional)                                                                                                                                                                                            | D3 to vendor — gap C          |
| LLM extraction                                                       | Self-hosted OpenAI-compatible gateway (or pre-release Groq per ADR-0045)                                                                                                                                                      | none                          |
| Summary / chat / triage / scheduler / translate / enrich / follow-up | Self-hosted OpenAI-compatible gateway (or pre-release Groq per ADR-0045)                                                                                                                                                      | none                          |
| 3D Explain (ADR-0048)                                                | Local deterministic processing of source text and current labs. Shared views use only shared summary and labs. Released models load from the app origin. Private review GLBs are selected and checked in browser memory only. | none                          |
| Voice STT/TTS + LLM                                                  | Workers AI (transitional)                                                                                                                                                                                                     | D4 transient — gap C          |
| Report storage                                                       | Cloudinary (transitional default) or S3-compatible storage (`STORAGE_PROVIDER=s3`; HA-012 for prod)                                                                                                                           | D3 to vendor by default today |
| Auth                                                                 | Clerk (session verified locally per request)                                                                                                                                                                                  | D1 only                       |
| Billing                                                              | Stripe / Razorpay                                                                                                                                                                                                             | D1 only                       |
| Telemetry                                                            | none external by default (see below)                                                                                                                                                                                          | none                          |

The hosted-LLM opt-in (`ALLOW_HOSTED_PHI_LLM=true` + `AI_PROVIDER=groq`)
exists for non-PHI, staging, and synthetic runs and benchmark comparisons.
Production boot and `getLLM` refuse Groq **unless both**
`ALLOW_HOSTED_PHI_LLM=true` **and** `PRE_RELEASE_ALLOW_HOSTED_LLM=true` are
explicitly set alongside `GROQ_API_KEY` (ADR-0045, time-boxed pre-release
early-access mode with automatic egress PII scrubbing and loud boot warning).
Outside production, `getLLM` refuses PHI tasks when `ALLOW_HOSTED_PHI_LLM` is
absent (tests/llm-routing.test.mjs).

## Telemetry processors (P5)

Telemetry is a data flow like any other, so each processor is listed with the enforcement that keeps PHI out of it. None of them may receive D2–D5 content.

| Processor                                        | What it receives                  | Enforcement (code + test)                                                                                                 |
| ------------------------------------------------ | --------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| pino logs (`src/lib/logger.ts`)                  | JSON log lines, local stdout only | every argument passes the T5.1 redactor; `tests/logger.test.mjs` proves no PHI in a log line                              |
| OpenTelemetry collector (`deploy/compose`)       | spans + metrics metadata          | span attributes and metric names are allowlisted and PHI-scrubbed; `tests/telemetry.test.mjs`                             |
| Sentry / GlitchTip (`src/lib/error-tracking.ts`) | error events                      | all data-collection categories off; `beforeSend`/`beforeBreadcrumb` redact; user dropped; `tests/error-tracking.test.mjs` |
| PostHog (`src/lib/analytics.ts`)                 | product events                    | closed event/property allowlist, HMAC person id, no person properties, no browser SDK; `tests/analytics.test.mjs`         |

Content capture (prompt/completion text in traces, session replay, autocapture) is **not permitted** on PHI pages. LLM spans record model, tokens, latency and prompt version only (`src/lib/llm-observability.ts`). Any change here needs an ADR and a Product/Clinical Verifier pass.

## Policy rules as of v0 (target state enforces, current state only _references_ them)

1. **Identity is server-derived** in every route. `src/middleware.ts` is the outer gate and `src/app/(app)/layout.tsx` is the inner gate; per-route `auth()` or `requireUser` is the third gate. T0.13 closes that triple, but the 26 direct Mongoose imports still rely on hand-rolled `userId` filters — P2 must replace them.
2. **D3 (source documents) never leaves the EU/India-region storage plane** in target state; today it crosses to the transitional vendor. That is the specific risk P3 implements against.
3. **D2/D4 access is loaned out per request**: a model (transitional Groq) may only be given the minimum context and only via the gateway in target state; today prompts include full extracted labs; route bodies feed `summarizeReport(text)` with the whole document.
4. **No patient-facing AI output without the information-only disclaimer** (N4); current code enforces on chat/report/voice/triage surfaces; share, translated summary, and lab structure API lack server-side enforcement (tracked).
5. **Audit hashes cannot be decrypted or redacted** (D5). Retention windows per P11.

## Non-compliance in current state (acceptance tracked in `_findings_`)

- LOINC allowlist now exists: T4.2 (da2c0d9) retired `CURATED_LOINC` and wired the curated table (`src/data/analytes.v1.json` via `src/lib/loinc.ts`) as the single code source; N3 fail-closed _behaviour_ is unchanged (no `loinc` field on the extraction zod schema, writes always via `normalizeLab`) and FHIR re-checks every emitted code against the table (`isCuratedCodeFor`).
- 8 routes lack `try/catch` → unhandled rejections become 500s. P2/P9.
- The shared disclaimer component exists now (T4.8): `src/lib/disclaimers.ts` + `src/components/AiDisclaimer.tsx`, with a surface coverage test. Voice-worker copy and the unbuilt email/WhatsApp surfaces remain outside it.

## Machine mirrors

- Every rule in this document has a gate: `npm run lint`, `npm run typecheck`, `npm test`, and the C/P skills in `docs/agent/PROGRESS.md`. Updating it without touching the gate is a bug in either the gate or this policy.

(Remarks: keep primitives as-is per playbook §5.2; target-state rows each tie to an accepted phase.)
