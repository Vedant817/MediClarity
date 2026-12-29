---
name: design-principles
description: >-
  MediClarity's durable engineering and product decision-making principles,
  precedence ladder, error-correction hierarchy, tiered verification rules,
  independent-vs-approval matrix, and principle-update workflow. Use when
  making architectural, clinical-safety, API, data-flow, UI/UX, or trade-off
  decisions, reviewing diffs, resolving conflicts between competing good
  options, or explicitly invoked as /design-principles.
---

# MediClarity Design Principles

> **Status:** Active (founder-approved 2026-12-29).  
> **Scope:** Governs MediClarity engineering and product trade-offs. Defers to
> `MEDICLARITY_BUILD_PLAYBOOK.md` §1 Non-Negotiables (`N1–N11`) whenever
> instructions conflict.

## Triggers

**Activate when:**

- Explicitly invoked as `/design-principles`.
- Choosing between competing architectures, libraries, storage/AI providers, UI patterns, or scope cuts.
- Designing or changing any patient-facing AI surface, API route, auth/tenant seam, DB schema, dependency, feature flag, or visual token.
- Updating `docs/adr/`, resolving a verifier finding, or proposing a new durable principle.

**Do NOT activate for:**

- Pure factual lookups ("where is `auth()` called?").
- Mechanical formatting or single-line typo fixes that introduce no trade-off or boundary change.

## Precedence & Sources of Truth

Do not duplicate rules owned elsewhere; read the owning document before deciding:

1. **Hard safety law (non-overridable):** `MEDICLARITY_BUILD_PLAYBOOK.md` §1 (`N1–N11`) — enforced in `docs/clinical/CLINICAL_ACCEPTANCE.md`, `docs/clinical/SURFACES.md`, `docs/security/DATA_FLOW_POLICY.md`, and `src/lib/disclaimers.ts`.
2. **This skill (`/design-principles`) & `/project-goals`:** Durable trade-off principles, tiered verification, and approval boundaries for ongoing work (refines `docs/adr/0015-startup-run-operating-contract.md` by replacing one-size-fits-all 3-verifier overhead with risk-tiered verification).
3. **Architecture & wedge contracts:** `docs/adr/0016-core-wedge-and-feature-flags.md` (`docs/architecture/CORE_WEDGE.md`), `docs/adr/0045-pre-release-free-tier-hosted-llm.md`, `docs/adr/0046-remove-ollama.md`, `docs/adr/0047-mobile-app-expo.md`, `docs/adr/0050-live-voice-camera-assistant.md`.
4. **Repository docs:** `AGENTS.md`, `docs/design/DESIGN_SYSTEM.md`, `docs/architecture/ROUTES.md`, `README.md`.

## Durable Principles (Trade-off Setters)

1. **Safety fails closed; never delegate invariants to prompts.**
   - Non-diagnostic (`N1`), printed-range-only (`N2`), curated-LOINC-only (`N3`), mandatory disclaimer (`N4`), server-derived identity (`N6`), allowlisted processors (`N7`), and `112` emergency-safe copy (`N11`) are enforced in code before LLM/paywall/budget calls.
   - When safety and conversion/latency/convenience conflict, safety wins.
2. **Fix at the highest reliable layer (error-correction hierarchy).**
   - Prefer (1) **API/type/module design** that makes bugs unrepresentable (e.g., `src/lib/env.ts` single config seam, `@/server/repositories` tenant seam, ESLint restrictions in `eslint.config.mjs`) → (2) **deterministic tests/checks** (property/exhaustive tests per `docs/quality/INVARIANTS.md`, CI ratchets) → (3) **runtime verification** (real API/browser/emulator checks) → (4) **written rules/prose** only as a last resort.
3. **Protect the core wedge; isolate secondary surfaces behind flags.**
   - Per `ADR-0016`, the wedge (upload/ingest, structured results, trends, share links, doctor packet, paywall, retest reminders) is never flag-gated.
   - Secondary surfaces (`FEATURE_VOICE`, `FEATURE_VOICE_VISION`, `FEATURE_APPOINTMENTS`, `FEATURE_MEDICATIONS`, `FEATURE_RECORD_CHAT`, `FEATURE_LAB_API`) stay behind server-side kill-switch flags returning `404` when disabled.
4. **Zero PHI persistence or leakage by default.**
   - Ephemeral media (live camera frames, short voice clips per `ADR-0050`) is processed in request memory only, EXIF-stripped, and never written to DB, object storage, logs, traces, Sentry, or PostHog.
   - Hosted LLM egress in pre-release mode (`ADR-0045`) stays double-opt-in with `scrubForExternalApi` (`src/server/security/egress-guard.ts`). Never add Gemini, OpenAI, Pinecone, LangGraph, or Ollama to runtime.
5. **Evidence before assumptions; honesty over polish.**
   - Distinguish **measured** (command output, file line, test count) from **target/assumption** and **unverified**. Never invent reference ranges, LOINC codes, clinical claims, compliance certifications (`N9`/`N10`), or benchmark results.
6. **Matte, restrained, accessible UI over decoration.**
   - Follow `docs/design/DESIGN_SYSTEM.md` tokens (`brand-*`), light-only theme, WCAG AA contrast, ≥44px mobile touch targets, and red reserved strictly for critical findings.
   - On mobile (`mobile/src/theme.ts`), keep flat matte solid surfaces (no glossy gradients, decorative glow, or heavy elevation). Preserve layout clarity and low visual noise across web and APK.
7. **Stay ₹0-friendly and reversible during pre-release.**
   - Do not introduce mandatory paid infrastructure, GPU runners, or vendor lock-in while `HA-016` remains open. Keep Stripe in **test mode** (free, enabled for early-access testers on USD `/pricing`, checkout, portal, and webhooks) — do not remove or disable it under the ₹0 constraint. Prefer small, isolated, flag-gated, easily reversible changes over wide rewrites.
8. **Single source of truth & small context.**
   - Read env exclusively via `src/lib/env.ts`; access DB exclusively via `tenantRepos`/`systemRepos`; keep `ROUTES.md` (`check-routes-coverage.mjs`) and `PROGRESS.md` (`check-ledger.mjs`) in lockstep with code. Reference docs instead of duplicating them.

## Risk-Tiered Verification

Matches your chosen policy (defer to `N1–N11`, scale verification to blast radius):

| Tier            | Change type                                                                                                                                                    | Required verification before marking done                                                                                                                                                                                                            |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **T1 · Low**    | Copy, comments, docs, isolated CSS/layout tweaks not touching safety copy, tokens, or schemas                                                                  | Relevant targeted checks + `npm run lint && npm run typecheck` (or `mobile`/`voice` equivalents); visual check if UI changed; confirm zero unintended diff                                                                                           |
| **T2 · Medium** | Bug fixes, non-safety API tweaks, performance improvements, test additions, scripts                                                                            | `npm run lint && npm run typecheck && npm test` (+ `voice:test`/`voice:typecheck` if `cloudflare/voice-agent/**` touched, `npm run build` if routes/pages/config touched, `test:integration` for DB/route logic); runtime proof of fix               |
| **T3 · High**   | Clinical/safety/refusal/disclaimer/analyte logic, auth/tenant/PHI/crypto/data-flow changes, DB migrations, new AI/multimodal features, architectural refactors | Full Tier 2 gates + `test:security` + `check-routes-coverage.mjs` + `check-ledger.mjs` + **all 3 independent verifier perspectives** (Technical, Product/Clinical, System-Design Critic) inspecting the spec & diff with reproduced command evidence |

## Decision Authority: Independent vs Founder Approval

| Agent may decide & execute independently                                               | Must get founder approval BEFORE acting                                                                                                                   |
| -------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Bug fixes that preserve existing contracts, safety rules, and schemas                  | **Playbook §3.9:** real money/spend, legal/compliance sign-off, real credentials/secrets, production deploys processing real PHI, external communications |
| Refactors inside existing module seams with full tests passing                         | **DB schema changes or migrations** (`src/models/*`, `scripts/migrations/*`)                                                                              |
| Adding/strengthening unit, property, integration, or regression tests                  | **New runtime dependencies** (root, `mobile/`, or `cloudflare/voice-agent/`)                                                                              |
| Docs/ledger updates (`PROGRESS.md`, `FINDINGS.md`, `ROUTES.md`) matching verified code | **Pushing or merging to `main`** (and production Vercel/Cloudflare deploys)                                                                               |
| Reversible, low-cost internal helpers with no new vendor or data egress                | **UI visual language / brand token changes** (palette, typography, radii, matte flat rule, motion system)                                                 |
| Running read-only research, audits, benchmarks, dry-runs, and local checks             | **Creating new ADRs or formally deferring/dropping** a playbook requirement or metric target                                                              |
| Fixing safety regressions to restore existing `N1–N11` invariants                      | **Changing AI/safety prompts, disclaimers, refusal wording, or curated analyte bounds** (`src/data/analytes.v1.json`)                                     |
| Keeping existing secondary kill-switch flags disabled on incident                      | **Adding new feature flags or enabling previously flag-off expansion features** (`P10` / `src/lib/expansion/*`)                                           |

## Workflow: Applying Principles to a Decision

1. **Frame the decision:** State the competing options, affected wedge/secondary surface (`ADR-0016`), and risk tier (`T1`/`T2`/`T3`).
2. **Check approval boundary:** If any item falls in the right-hand column above, stop before editing/deploying and ask the founder with options and trade-offs.
3. **Check `N1–N11` and owning docs:** Verify against `CLINICAL_ACCEPTANCE.md`, `DATA_FLOW_POLICY.md`, `DESIGN_SYSTEM.md`, and `INVARIANTS.md`. Cite exact file paths.
4. **Pick the highest-layer fix:** Apply the error-correction hierarchy (API/type seam → deterministic check → runtime proof → prose rule).
5. **Execute & verify at tier:** Run the required checks for `T1`/`T2`/`T3` and capture actual outputs.
6. **Record durable shifts:** If the decision creates a new precedent or changes a principle, propose an ADR draft (awaiting approval per table above) and run the Update Protocol below.

## Expected Output Template

```markdown
### Decision Check (`/design-principles`)

- **Decision:** <one-line choice>
- **Risk tier:** T1 | T2 | T3 — <reason>
- **Approval required:** No (independent) | Yes — <category & specific ask>
- **Principles applied:** <IDs + cited repo file paths>
- **Competing options rejected:** <option -> concrete trade-off or invariant violated>
- **Highest-layer enforcement:** <API/type seam | test/lint gate | runtime check | prose>
- **Verification run:** <commands + observed pass/fail counts>
- **Open risks / follow-ups:** <unverified items or ADR needed>
```

## Update Protocol

Update this skill (never silently rewrite) when a validated decision changes how trade-offs are settled:

1. **Trigger:** A founder-approved ADR, a post-incident finding in `docs/agent/FINDINGS.md`, or a repeated failure pattern showing a prose rule should be promoted to a lint/test/type seam.
2. **Evidence required:** Link the ADR/finding/commit/command output proving the change is durable (not a one-off workaround).
3. **Edit proposal:** Propose the minimal diff to this `SKILL.md` (and add/update a matching case in `./evals/cases.md`). Delete stale rules that are now enforced deterministically.
4. **Approval:** Because changing durable governance affects future sessions, present the diff to the founder for approval before finalizing.

## Validation & Evaluation

- Self-check before finishing any decision: every cited path exists, tier matches blast radius, approval boundary was respected, and zero unverified claims are phrased as facts.
- Run consistency evaluations using [evals/cases.md](./evals/cases.md) (recommended with a fresh subagent or blind grader scoring each rubric criterion `PASS`/`FAIL`).
