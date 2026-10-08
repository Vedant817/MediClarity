# MediClarity Progress Ledger
_Last updated: 2026-10-08 by Orchestrator (session 1; session began 2026-10-07 and spanned the date boundary)_

## Current position
- Phase: P0 Bootstrap & Baseline Audit (branch `phase/p0-bootstrap`)
- Active task: T0.2 (AGENTS.md / README rewrite) — next
- Next 3: T0.2, T0.3, T0.4
- Open risks: `npm install --legacy-peer-deps` required while LangChain peer ranges are unmet (README-documented); `node_modules` was externally deleted twice mid-session (environment instability) — gates are now run atomically with the commit; Node 24.13.1 in use (T0.3 pins the minimum).
- Blocked on human: HA-001 (branch protection), HA-002 (git push access)

## Milestones
| Phase | Status | Merged | Tag | Exit review |
|---|---|---|---|---|
| P0 Bootstrap & Baseline Audit | IN-PROGRESS | – | v0.2.0 | – |
| P1 Golden-Set Eval Harness | TODO | – | v0.3.0 | – |
| P2 Security/PHI Hardening | TODO | – | v0.4.0 | – |
| P3 Open-Source Inference + Async Pipeline | TODO | – | v0.5.0 | – |
| P4 Clinical Correctness | TODO | – | v0.6.0 | – |
| P5 Observability | TODO | – | v0.7.0 | – |
| P6 Pro Monetization & Retention | TODO | – | v0.8.0 | – |
| P7 Multi-Tenancy & B2B Lab API | TODO | – | v0.9.0 | – |
| P8 Interoperability | TODO | – | v0.10.0 | – |
| P9 Scale & Reliability | TODO | – | v0.11.0 | – |
| P10 Expansion Features | TODO | – | v0.12.0 | – |
| P11 Compliance & Trust | TODO | – | v0.13.0 | – |
| P12 GTM + YC/VC Package | TODO | – | v0.14.0 | – |
| P13 Final Full-System Audit | TODO | – | v1.0.0 | – |

## Tasks
| ID | Title | Status | Depends | Branch | Commits | ADRs | Verifiers (T/P/S) | Notes |
|---|---|---|---|---|---|---|---|---|
| T0.1 | Agent ledger and ADR scaffolding | DONE | – | task/T0.1-ledger | 3db3aea (merge 8ae08a3) | 0001,0002 | T:n/a (scaffolding), P:PASS-WITH-MINORS, S:n/a | Product Verifier findings F-P1–F-P6 applied in the RECORD commit (2026-10-08) |
| T0.2 | Update AGENTS.md / README | DONE | T0.1 | task/T0.2-agent-docs | 33cd079 (merge 59c8f3e) | | T:n/a (docs task), P:PASS-WITH-MINORS, S:n/a | Verifier findings F-P8–F-P14 applied in the RECORD commit (2026-10-08) |
| T0.3 | Node/tooling pinning | TODO | T0.1 | | | | | |
| T0.4 | GitHub Actions CI | TODO | T0.3 | | | | | |
| T0.5 | Pre-commit hooks | TODO | T0.3, T0.4 | | | | | |
| T0.6 | Env validation with zod | TODO | T0.3 | | | | | |
| T0.7 | Dependency hygiene | TODO | T0.3, T0.6 | | | | | |
| T0.8 | Repo hygiene | TODO | T0.4 | | | | | |
| T0.9 | Test infrastructure expansion | TODO | T0.3, T0.4 | | | | | |
| T0.10 | Baseline audit by all verifiers | TODO | T0.6, T0.8 | | | | | |
| T0.11 | Architecture docs baseline | TODO | T0.10 | | | | | |
| T1.1 | Dataset schema and layout | TODO | T0.1 | | | | | |
| T1.2 | Synthetic Indian lab report generator | TODO | T1.1 | | | | | |
| T1.3 | Runner (pipeline-agnostic) | TODO | T1.1, T0.6 | | | | | |
| T1.4 | Scorer | TODO | T1.1 | | | | | |
| T1.5 | Baseline runs | TODO | T1.2, T1.3, T1.4 | | | | | |
| T1.6 | CI regression gate | TODO | T1.4, T1.5, T0.4 | | | | | |
| T1.7 | Real-data track (consented, de-identified) | TODO | T1.1 | | | | | |
| T1.8 | Determinism and versioning of the pipeline | TODO | T1.3 | | | | | |
| T1.9 | Public accuracy page `/accuracy` | TODO | T1.5, T1.6 | | | | | |
| T1.10 | Methodology doc | TODO | T1.4 | | | | | |
| T2.1 | Threat model (STRIDE) + data inventory | TODO | T0.10 | | | | | |
| T2.2 | Data access layer (repositories) | TODO | T0.6 | | | | | |
| T2.3 | Envelope encryption library + KMS abstraction | TODO | T0.6 | | | | | |
| T2.4 | Encrypt PHI fields at rest | TODO | T2.2, T2.3 | | | | | |
| T2.5 | Migration of existing plaintext data | TODO | T2.4 | | | | | |
| T2.6 | PHI minimization | TODO | T2.4 | | | | | |
| T2.7 | Cloudinary short-term hardening | TODO | T0.10 | | | | | |
| T2.8 | S3-compatible object storage (target) | TODO | T2.3, T2.7 | | | | | |
| T2.9 | HTTP security headers and CSP | TODO | T0.6 | | | | | |
| T2.10 | Outbound egress & SSRF (DNS rebinding) | TODO | T0.10 | | | | | |
| T2.11 | Distributed rate limiting | TODO | T0.10 | | | | | |
| T2.12 | Share link hardening | TODO | T0.10 | | | | | |
| T2.13 | Webhook idempotency & ordering (Stripe now, Razorpay later) | TODO | T0.10 | | | | | |
| T2.14 | Tamper-evident audit log | TODO | T0.10, T2.1 | | | | | |
| T2.15 | Retention & right-to-erasure workflow (DPDP) | TODO | T2.4, T2.14 | | | | | |
| T2.16 | Voice cost & abuse caps | TODO | T0.10 | | | | | |
| T2.17 | Secrets management & rotation runbook | TODO | T0.6 | | | | | |
| T2.18 | Abuse controls for the free tier | TODO | T0.6 | | | | | |
| T2.19 | Security test suite | TODO | T2.2, T0.9 | | | | | |
| T3.0 | Monorepo restructure (if not done) | TODO | T0.1 | | | | | |
| T3.1 | LLM gateway & client abstraction | TODO | T2.3, T1.3 | | | | | |
| T3.2 | Model selection via the eval harness | TODO | T1.5 | | | | | |
| T3.3 | Structured output enforcement | TODO | T3.1 | | | | | |
| T3.4 | Self-hosted deployment packaging | TODO | T3.1, T3.5 | | | | | |
| T3.5 | Job queue | TODO | T2.11 | | | | | |
| T3.6 | Upload idempotency & dedupe | TODO | T3.5 | | | | | |
| T3.7 | Quota reservation hardening | TODO | T3.5 | | | | | |
| T3.8 | Async ingest API + UX | TODO | T3.5, T3.6, T3.7 | | | | | |
| T3.9 | Budgets, caching, timeouts, fallback policy | TODO | T3.1 | | | | | |
| T3.10 | Open OCR track behind an OCR provider interface | TODO | T1.3, T3.1 | | | | | |
| T3.11 | Prompt-injection-safe extraction | TODO | T3.1 | | | | | |
| T3.12 | Remove PHI from Groq paths & update the Data Flow Policy | TODO | T3.1, T3.10 | | | | | |
| T4.1 | Curated analyte table (~60 Indian analytes) | TODO | T0.1 | | | | | |
| T4.2 | Fail-closed mapping engine | TODO | T4.1, T3.0 | | | | | |
| T4.3 | LOINC provenance in outputs | TODO | T4.2 | | | | | |
| T4.4 | UCUM units & conversions; display policy | TODO | T4.1 | | | | | |
| T4.5 | Reference range provenance & flag logic | TODO | T4.1 | | | | | |
| T4.6 | Critical value detection (conservative) | TODO | T4.1, T4.5 | | | | | |
| T4.7 | Clinical acceptance document | TODO | T4.1, T4.5, T0.10 | | | | | |
| T4.8 | Disclaimer system | TODO | T4.1, T0.10 | | | | | |
| T4.9 | Non-diagnostic red-team suite | TODO | T4.8 | | | | | |
| T4.10 | Summary faithfulness guard | TODO | T3.3, T4.1 | | | | | |
| T5.1 | PHI redaction library | TODO | T2.4 | | | | | |
| T5.2 | Structured logging | TODO | T5.1 | | | | | |
| T5.3 | OpenTelemetry tracing & metrics | TODO | T5.1, T3.5 | | | | | |
| T5.4 | Langfuse (self-hosted) for LLM observability | TODO | T5.1, T5.3 | | | | | |
| T5.5 | Error tracking | TODO | T5.1 | | | | | |
| T5.6 | Product analytics (PostHog) | TODO | T5.1 | | | | | |
| T5.7 | SLOs, dashboards, alerts | TODO | T5.3, T5.4 | | | | | |
| T5.8 | Cost-per-report metric | TODO | T3.9, T5.3 | | | | | |
| T6.1 | Positioning & scope freeze | TODO | T4.8 | | | | | |
| T6.2 | Paywall after report #2 | TODO | T6.1, T0.10 | | | | | |
| T6.3 | Trends & delta view | TODO | T4.4, T4.5, T6.2 | | | | | |
| T6.4 | Chronic retest reminders (retention loop) | TODO | T3.5, T5.6 | | | | | |
| T6.5 | Doctor packet polish | TODO | T4.8, T6.3 | | | | | |
| T6.6 | INR pricing + Razorpay/UPI alongside Stripe | TODO | T0.10 | | | | | |
| T6.7 | Family profiles (Pro Family) | TODO | T7.1 | | | | | |
| T6.8 | Credits / pay-per-report | TODO | T6.2, T2.13 | | | | | |
| T6.9 | Experiment framework | TODO | T5.6 | | | | | |
| T6.10 | Onboarding & activation | TODO | T6.1 | | | | | |
| T6.11 | Account & billing settings | TODO | T6.2, T2.15 | | | | | |
| T7.1 | Organization model & auth decision | TODO | T2.2, T0.10 | | | | | |
| T7.2 | RBAC | TODO | T7.1 | | | | | |
| T7.3 | Tenant isolation test suite | TODO | T7.1, T7.2, T0.10 | | | | | |
| T7.4 | Org-owned API keys with scopes & environments | TODO | T7.1, T2.14 | | | | | |
| T7.5 | Per-org quotas, metering, billing | TODO | T7.1, T2.13 | | | | | |
| T7.6 | Lab Structure API v1 hardening | TODO | T7.1, T2.10, T3.5 | | | | | |
| T7.7 | OpenAPI 3.1 spec + docs site | TODO | T7.6 | | | | | |
| T7.8 | SDKs (TS + Python) | TODO | T7.7 | | | | | |
| T7.9 | Idempotency keys (API-wide) | TODO | T7.1, T2.11 | | | | | |
| T7.10 | Signed outbound webhooks | TODO | T7.1, T3.5 | | | | | |
| T7.11 | Developer dashboard | TODO | T7.4, T7.5 | | | | | |
| T7.12 | White-label share pages & lab branding | TODO | T7.1 | | | | | |
| T7.13 | Lab staff portal & bulk upload | TODO | T7.1, T3.5, T7.6 | | | | | |
| T7.14 | SLA & latency targets (proposed) | TODO | T5.7, T9.1 | | | | | |
| T7.15 | Design-partner pilot kit | TODO | T7.1 | | | | | |
| T8.1 | FHIR R4 resources | TODO | T4.1, T4.4 | | | | | |
| T8.2 | FHIR validation in CI | TODO | T8.1, T0.4 | | | | | |
| T8.3 | Export surfaces | TODO | T8.1, T7.6 | | | | | |
| T8.4 | Medplum adapter (optional, behind an interface) | TODO | T8.1 | | | | | |
| T8.5 | HL7 v2 ORU^R01 ingest | TODO | T4.2, T4.4 | | | | | |
| T8.6 | ABDM / ABHA research & PHR path | TODO | T8.1 | | | | | |
| T8.7 | SMART on FHIR (later) | TODO | T8.1 | | | | | |
| T8.8 | Import from FHIR | TODO | T8.1, T4.2 | | | | | |
| T9.1 | Load tests (k6) | TODO | T3.4, T3.5 | | | | | |
| T9.2 | Horizontal scaling & backpressure | TODO | T3.5, T9.1 | | | | | |
| T9.3 | Data platform ADR: Mongo scale plan vs Postgres migration | TODO | T2.2, T9.1 | | | | | |
| T9.4 | Caching | TODO | T2.11, T9.3 | | | | | |
| T9.5 | Backups, DR, RPO/RTO | TODO | T2.3, T2.8, T9.3 | | | | | |
| T9.6 | Data residency & multi-region | TODO | T9.3, T2.8 | | | | | |
| T9.7 | Chaos & failure testing | TODO | T9.2, T9.4 | | | | | |
| T9.8 | Rate-limit fairness & abuse at scale | TODO | T2.11, T9.2 | | | | | |
| T9.9 | Cost model | TODO | T5.8, T9.1 | | | | | |
| T9.10 | Release engineering | TODO | T3.4, T9.5 | | | | | |
| T10.1 | WhatsApp Cloud API bot (consent-first) | TODO | T3.5, T2.11, T5.6 | | | | | |
| T10.2 | Indic voice GA on open models | TODO | T3.1, T5.6 | | | | | |
| T10.3 | Multilingual text via IndicTrans2 | TODO | T3.1, T4.8 | | | | | |
| T10.4 | Radiology report explainer (text only) | TODO | T3.1, T4.9 | | | | | |
| T10.5 | Prescription & discharge summary explainer | TODO | T3.1, T4.9 | | | | | |
| T10.6 | Medication interaction flags | TODO | T0.10 | | | | | |
| T10.7 | Wearables (Health Connect / HealthKit via mobile) | TODO | T10.8 | | | | | |
| T10.8 | Mobile app (Expo React Native) with an offline encrypted vault | TODO | T7.1, T3.8 | | | | | |
| T10.9 | Clinician view | TODO | T7.2, T7.12 | | | | | |
| T10.10 | ABDM PHR app features | TODO | T8.6 | | | | | |
| T10.11 | Predictive trend insights (non-diagnostic) | TODO | T6.3 | | | | | |
| T10.12 | 3D Explain expansion | TODO | T4.8 | | | | | |
| T10.13 | Referral marketplace (directory, not medical advice) | TODO | T7.1 | | | | | |
| T10.14 | Insurance claim document structuring | TODO | T3.1, T4.9 | | | | | |
| T10.15 | Wider eval coverage for P10 features | TODO | T1.4 | | | | | |
| T11.1 | DPDP Act 2023 + DPDP Rules compliance pack | TODO | T2.15, T2.14 | | | | | |
| T11.2 | HIPAA readiness checklist + BAA vendor matrix | TODO | T2.1, T5.5 | | | | | |
| T11.3 | SOC 2 readiness via open tooling | TODO | T11.2, T0.4 | | | | | |
| T11.4 | Pen-test checklist & self-assessment | TODO | T2.19, T0.4 | | | | | |
| T11.5 | Privacy policy & terms rewrite | TODO | T2.1, T11.1 | | | | | |
| T11.6 | Trust center page | TODO | T11.5, T5.7 | | | | | |
| T11.7 | Access reviews & admin tooling | TODO | T7.2, T2.14 | | | | | |
| T12.1 | Competitor matrix | TODO | T0.1 | | | | | |
| T12.2 | YC application answers | TODO | T12.1, T5.6 | | | | | |
| T12.3 | 1-minute founder video script | TODO | T12.2 | | | | | |
| T12.4 | Demo script | TODO | T3.8, T1.9 | | | | | |
| T12.5 | Pitch deck | TODO | T12.2, T1.9 | | | | | |
| T12.6 | Financial model | TODO | T9.9, T6.6 | | | | | |
| T12.7 | Landing page copy & launch plan | TODO | T6.1, T12.1 | | | | | |
| T12.8 | Design-partner outreach templates (drafts only) | TODO | T12.7 | | | | | |
| T12.9 | Metrics dashboard spec | TODO | T5.6, T6.2 | | | | | |
| T12.10 | Investor update template | TODO | T12.9 | | | | | |
| T12.11 | Data room checklist | TODO | T11.1, T11.2 | | | | | |
| T12.12 | Final consistency pass | TODO | T12.11 | | | | | |
| T13.1 | Final audit — Technical Verifier full-system run | TODO | T11.4, T12.12 | | | | | |
| T13.2 | Final audit — Product/Clinical Verifier surface sweep | TODO | T11.5, T12.12 | | | | | |
| T13.3 | Final audit — System-Design Critic architecture review | TODO | T12.12 | | | | | |
| T13.4 | Final audit — holdout eval run + publication HA | TODO | T13.1, T13.2, T13.3 | | | | | |
| T13.5 | Final audit — fix all BLOCKER/MAJOR findings | TODO | T13.4 | | | | | |
| T13.6 | Final audit — docs refresh, project-complete block, tag v1.0.0 | TODO | T13.5 | | | | | |

## Decisions log (short; details in ADRs)
- 2026-10-07 ADR-0001 branching model: one branch per phase, task branches, `--no-ff` merges, no squash/rebase/force-push on `main`/`phase/*`.
- 2026-10-07 ADR-0002 adopt `MEDICLARITY_BUILD_PLAYBOOK.md` as the authoritative build plan; supersedes the historical Agent 0–5 plan.

## Coverage baseline (recorded at T0.9)
- `npm test`: 150 pass / 0 fail (node --test), measured 2026-10-08 on Node 24.13.1. This is the post-T0.1 count: 146 baseline tests + 4 ledger tests added by T0.1. The pre-T0.1 baseline (146) was measured 2026-10-07.
- Coverage: _to be measured in T0.9_.

## Session summaries
- 2026-10-07 session 1: baseline gates verified green (lint 0 errors / 1 warning, typecheck clean, 146/146 tests, build OK). Created ledger, ADR-0001/0002, ledger check script + test. See `docs/agent/SESSION_LOG.md`.
