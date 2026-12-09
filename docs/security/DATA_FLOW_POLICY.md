# Data flow policy v0 (T0.10 / T0.11)

Scope: states which processor may receive which data class _now_, versus the target state. `Groq`, `Workers AI` (LLM + STT), `Mistral OCR`, and `Cloudinary` are all marked **transitional** (TARGET SCORE v1 will change these for S3-compatible India-region storage + self-hosted open-weight inference behind a gateway + envelope encryption).

## Data classes (from `docs/security` invariants and the playbook §1)

- **D0** — non-sensitive: marketing text, plan names, public docs.
- **D1** — authentication/identity per Clerk tokens; no PHI.
- **D2** — structured health data: lab results, values, units, ranges, identifiers of source lab, provider links.
- **D3** — source documents: the original PDF/image of a lab report.
- **D4** — free-text patient contact: message bodies, triage free-text, symptom text (potentially sensitive).
- **D5** — audit trails: hash-chained append-only log of actions (identity + event, must be non-erasable, never decrypted in a way that leaks payload).

## Now vs Target

| Processor                                     | Now                                                     | Target (P2/P3)                                                        | Data class allowed NOW   |
| --------------------------------------------- | ------------------------------------------------------- | --------------------------------------------------------------------- | ------------------------ |
| Clerk                                         | live auth                                               | same                                                                  | D1 only                  |
| MongoDB (`mongod`, single instance now)       | unsafe: single DB, app-side filters (`userId`)          | RLS-aware, encrypted at column/field level, per-tenant DEK            | D2/D4/D5                 |
| Cloudinary (transitional)                     | hosts D3 uploads                                        | replaced by S3-compatible India-region with envelope encryption + KMS | D3 today                 |
| Mistral OCR (transitional)                    | processes D3 PDFs/images                                | self-hosted OCR behind gateway, no egress of D3                       | D3 today                 |
| Groq LLM (transitional)                       | handles D2/D4 on PHI paths including summary and triage | self-hosted open-weight inference behind gateway                      | D2/D4 today              |
| Workers AI (LLM + STT, voice)                 | STT + LLM on voice input; prompt injection surface      | sandboxed, no retention; sensitive transcript handling via policy     | D4 (transient)           |
| Stripe                                        | billing only                                            | same                                                                  | D1 only — reads no PHI   |
| Cloudflare Voice infra                        | transport                                               | same                                                                  | D1 transport only        |
| Patient-facing outputs (PDF, WhatsApp, email) | only safety disclaimers (no 112 yet on docs/email)      | same content + 112 + non-diagnostic copy                              | D2/D4 summary (redacted) |

## Policy rules as of v0 (target state enforces, current state only _references_ them)

1. **Identity is server-derived** in every route. `src/middleware.ts` is the outer gate and `src/app/(app)/layout.tsx` is the inner gate; per-route `auth()` or `requireUser` is the third gate. T0.13 closes that triple, but the 26 direct Mongoose imports still rely on hand-rolled `userId` filters — P2 must replace them.
2. **D3 (source documents) never leaves the EU/India-region storage plane** in target state; today it crosses to the transitional vendor. That is the specific risk P3 implements against.
3. **D2/D4 access is loaned out per request**: a model (transitional Groq) may only be given the minimum context and only via the gateway in target state; today prompts include full extracted labs; route bodies feed `summarizeReport(text)` with the whole document.
4. **No patient-facing AI output without the information-only disclaimer** (N4); current code enforces on chat/report/voice/triage surfaces; share, translated summary, and lab structure API lack server-side enforcement (tracked).
5. **Audit hashes cannot be decrypted or redacted** (D5). Retention windows per P11.

## Non-compliance in current state (acceptance tracked in `_findings_`)

- LOINC allowlist now exists: T4.2 (da2c0d9) retired `CURATED_LOINC` and wired the curated table (`src/data/analytes.v1.json` via `src/lib/loinc.ts`) as the single code source; N3 fail-closed _behaviour_ is unchanged (no `loinc` field on the extraction zod schema, writes always via `normalizeLab`) and FHIR re-checks every emitted code against the table (`isCuratedCodeFor`).
- 8 routes lack `try/catch` → unhandled rejections become 500s. P2/P9.
- No `AiDisclaimer` constant component → hand-copied strings, P10/P11.

## Machine mirrors

- Every rule in this document has a gate: `npm run lint`, `npm run typecheck`, `npm test`, and the C/P skills in `docs/agent/PROGRESS.md`. Updating it without touching the gate is a bug in either the gate or this policy.

(Remarks: keep primitives as-is per playbook §5.2; target-state rows each tie to an accepted phase.)
