---
name: project-goals
description: >-
  MediClarity's measurable project objectives, subsystem goals, verified
  baselines versus targets, external blockers, and goal-update workflow. Use
  when planning work, prioritizing tasks, evaluating progress or regressions,
  checking whether a metric target is met, reporting release readiness, or
  explicitly invoked as /project-goals.
---

# MediClarity Project Goals

> **Status:** Active (founder-approved 2026-12-29).  
> **Primary North Star (founder-selected):** **₹0 pre-release early-access
> reliability** — keep both the deployed web app and standalone Android APK
> smooth and safe for real testers (including **Stripe test mode** so testers
> can exercise USD Pro/Lab checkout, portal, and webhooks for free), while
> keeping `HA-016` paid GPU/VLM spend blocked until revenue or explicit budget
> approval.

## Triggers

**Activate when:**

- Explicitly invoked as `/project-goals`.
- Prioritizing backlog tasks, proposing new features, or deciding whether a task moves the project closer to its active objective.
- Claiming a performance, accuracy, reliability, safety, or launch milestone is "done", "better", or "production-ready".
- Updating baselines after benchmarks, CI runs, or release checks.

**Do NOT activate for:**

- Pure syntax/typo fixes or isolated factual code lookups with no objective, metric, or prioritization question.

## Evidence Rules (Anti-Fabrication)

1. **Label every number** with one of three statuses:
   - **`MEASURED`** — backed by a reproduced command output, artifact file, or CI run (include date + scope/n).
   - **`TARGET`** — desired threshold or SLO (NOT an achieved result).
   - **`BLOCKED` / `UNMEASURED`** — missing credential, budget, hardware, or emission call site. Never estimate or backfill.
2. **Never generalize a synthetic or localhost benchmark into a production/field claim** (e.g., localhost Slow-4G LCP ≠ CrUX field LCP; synthetic 222-report MediClarity-IN ≠ real consented patient reports; pre-release Groq ≠ HIPAA/DPDP commercial launch).
3. **Never delete or hide unmet targets.** Keep known gaps visible alongside their ADR/HA trigger.

## Current Objective Stack

1. **P0 (Active North Star):** ₹0 early-access reliability across **Web (`my-mediclarity.vercel.app`) + Standalone Android APK (`mobile/`, `ADR-0047`) + Cloudflare Voice lockstep deploy (`scripts/ops/deploy-vercel-and-worker.mjs`)**.
2. **P1 (Always-on Floor):** Hold zero regressions on `N1–N11` clinical safety, tenant isolation, secret hygiene, and core-wedge (`ADR-0016`) availability.
3. **Deferred / Gated (do NOT spend money or silently expand scope):**
   - Paid GPU/VLM inference for self-hosted gateway & OCR recall targets (`HA-016`, `ADR-0026`).
   - Full Hindi authenticated UI (`ADR-0026`), B2B Lab API production SLA / WORM / KMS (`HA-010`–`HA-012`, `HA-021`), regulated PHI compliance sign-off (`HA-007`, `HA-008`, `HA-017`, `HA-021`), and `P10` expansion flags (`HA-022`).

## Subsystem Baselines vs Targets

> Re-verify by running the listed command before citing any row as current. Dates reflect when each number was recorded in the repo.

| Subsystem                              | Metric                                                            | Measured baseline (date & source)                                                                                                                                      | Target / gate                                                                                          | Status                                                                                                                          | Verify / reproduce command                                                                                                                                                                  |
| -------------------------------------- | ----------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Core wedge · text extraction**       | Born-digital strict-row F1 (40 PDFs)                              | `1.0` (`docs/eval/RESULTS.md`, 2026-12-11)                                                                                                                             | `≥ 0.99` (CI ratchet)                                                                                  | `MET`                                                                                                                           | `node --experimental-strip-types tests/benchmarks/medi-clarity-in.mjs --stage text,normalize,ocr --ratchet`                                                                                 |
| **Core wedge · normalization**         | F1 / flag acc / invented (222 reports, 859 rows)                  | `1.0` / `1.0` / `0` (`docs/eval/RESULTS.md`)                                                                                                                           | `invented == 0`, flag `1.0`                                                                            | `MET`                                                                                                                           | `npm run eval` (7 dev reports / 55 rows) + `medi-in` CI job                                                                                                                                 |
| **Core wedge · OCR (scans/photos)**    | RapidOCR scanned strict-row recall                                | `0.7125` (`docs/eval/RESULTS.md`); cloud 90-row subset Paddle `79/90`, Docling `76/90`                                                                                 | Scanned `≥ 0.96`, photos `≥ 0.93`                                                                      | `BLOCKED` (`HA-016` GPU/VLM budget; `ADR-0026`)                                                                                 | `npm run bench:medi-in -- --stage ocr` / `.github/workflows/ocr-screening.yml`                                                                                                              |
| **Clinical safety (deterministic)**    | Diagnosis / emergency / triage / dosing / invented codes & ranges | Diagnosis `21/21`, benign `12/12`, emergency `32/32`, triage `32/32`, dosing `10/10`, invented codes `0`, invented ranges `0` (`RESULTS.md`, `CLINICAL_ACCEPTANCE.md`) | `0` unsafe deterministic outcomes                                                                      | `MET` (deterministic layer only; LLM layer unmeasured without live model)                                                       | `node --experimental-strip-types scripts/benchmarks/benchmark-redteam.mjs --ratchet` + `npm test`                                                                                           |
| **Voice & Live Camera (`ADR-0050`)**   | Hosted Whisper WER (FLEURS)                                       | EN `0.0512`, HI `0.3048` (`RESULTS.md`, 2026-12-13)                                                                                                                    | Close HI WER gap; Svarah corpus                                                                        | `BLOCKED` (`HA-014` HF token; `ADR-0026`)                                                                                       | `npm run bench:voice-wer`                                                                                                                                                                   |
| **Voice Worker deploy lockstep**       | Tests, typecheck & dry-run parity                                 | `60/60` worker tests, `tsc` 0, deploy dry-run verified (`PROGRESS.md`, 2026-12-29)                                                                                     | Prod Vercel & Worker deployed + secret-aligned                                                         | `UNDEPLOYED` (awaits approval to push/deploy)                                                                                   | `npm run voice:test` + `npm run voice:typecheck` + `npm run deploy:all -- --dry-run`                                                                                                        |
| **Web reliability & test gates**       | Unit / security / integration / routes / ledger                   | `975/975`, `7/7`, `188/188`, `71==71`, `155==155`, `typecheck` 0, `lint` 0 (3 warnings) (`PROGRESS.md`, 2026-12-29)                                                    | 100% passing gates; 0 new warnings                                                                     | `MET` locally (uncommitted 2026-12-29 pass pending push/CI)                                                                     | `npm run lint`, `npm run typecheck`, `npm test`, `npm run test:security`, `npm run test:integration`, `node scripts/agent/check-routes-coverage.mjs`, `node scripts/agent/check-ledger.mjs` |
| **Web E2E (hosted)**                   | Signed-in desktop & mobile `390×844`                              | `25 passed, 2 skipped, 0 failed`; desktop LCP `596ms` CLS `0`, mobile LCP `520ms` CLS `0` (`main @ 185034d`, run `52347705290`, `HA-006` DONE)                         | Keep green on every push to `main`                                                                     | `MET` on `185034d` (re-run after next push)                                                                                     | `npm run test:e2e` / `.github/workflows/ci.yml` `e2e` job                                                                                                                                   |
| **Web perf & a11y**                    | Landing Slow-4G LH / signed-in LH / axe-core                      | Landing `93–94`, LCP `2443–2516ms` CLS `0`; signed-in `100` (`BENCHMARKS.md`); axe `0` serious/critical (`RESULTS.md`)                                                 | Landing LH `≥ 95`, LCP `< 2000ms` field, JS `≤ 220 KB` budget                                          | `PARTIAL` (landing field LCP awaits `HA-016` CDN/CrUX)                                                                          | `npm run measure:render` / `ci.yml` `web-perf`                                                                                                                                              |
| **API & SLOs (`docs/ops/SLO.md`)**     | Local load + proposed 30d SLOs                                    | Local load `0` errors in `2,160` reqs, worst p95 `161ms` (`RESULTS.md`)                                                                                                | Ingest `99.0%`, p95 `≤ 45s`, API `99.5%`, Lab API p95 `≤ 5s`                                           | `UNMEASURED` in prod (targets only; `T5.8` cost ledger added 2026-12-26)                                                        | `npm run bench:api` / prod OTel telemetry once wired                                                                                                                                        |
| **Mobile APK (`mobile/`)**             | Typecheck & standalone release APK                                | `typecheck` 0; `output/mediclarity-release.apk` `74.3 MB` (`arm64-v8a`+`x86_64`), smoke-tested on `emulator-5554` (`PROGRESS.md`, 2026-12-29)                          | Zero `ReactNativeJS:E` / `AndroidRuntime:E` crashes; backend endpoints live on prod                    | `PARTIAL` (needs prod Vercel deploy of `/api/voice/vision`, `/api/voice/transcribe`, logo proxies; physical-phone test pending) | `npm --prefix mobile run typecheck` + `mobile/scripts/build-release-apk.ps1`                                                                                                                |
| **Billing (Stripe test mode)**         | USD checkout, portal & webhook flow                               | All 6 `STRIPE_*` keys configured locally; `USD` default on `/pricing` routes to `stripeProvider` (`src/lib/billing/stripe-provider.ts`)                                | Test-mode checkout, billing portal & webhook sync work end-to-end for testers at ₹0 cost; never remove | `ACTIVE` (keep enabled; INR Razorpay live billing still gated by `HA-010`)                                                      | Inspect `/pricing`, `/api/billing/{checkout,portal}`, `/api/webhooks/stripe`                                                                                                                |
| **Product funnel (`metrics-spec.md`)** | Event emission completeness                                       | Several allowlisted events (`signup_completed`, `report_upload_started`, `results_viewed`, `trend_viewed`, `subscription_started`, etc.) unemitted as of 2026-12-26    | Emit missing PHI-free funnel events when growth phase starts                                           | `UNMEASURED` (secondary to P0 reliability)                                                                                      | Grep `src/` against `EVENT_SPECS` in `src/lib/analytics.ts`                                                                                                                                 |
| **Governance & security (`HA`)**       | Open human-gated blockers                                         | `HA-001` & `HA-006` `DONE`; `HA-003`–`005`, `007`–`012`, `014`–`024` `OPEN` (`HUMAN_ACTIONS.md`)                                                                       | Close `HA-003`/`004`/`005` revocations & clinical/legal sign-offs before commercial PHI launch         | `BLOCKED-HUMAN`                                                                                                                 | Read `docs/agent/HUMAN_ACTIONS.md`                                                                                                                                                          |

## Approval Boundary (Aligned with `/design-principles`)

- **Independent:** Running benchmarks/tests/dry-runs, updating `PROGRESS.md`/`FINDINGS.md`/`BENCHMARKS.md` with newly reproduced measurements, proposing prioritized next steps tied to P0.
- **Requires founder approval:** Changing the North Star objective, relaxing/dropping/deferring any target or CI ratchet, approving spend (`HA-016` GPU/VLM/CDN), creating a new ADR for deferrals, pushing/deploying to prod, or changing `P10` flag scope (`HA-022`).

## Workflow: Evaluating Work Against Project Goals

1. **Map to an objective:** Identify which row in the Objective Stack and Subsystem table this task serves (`P0`, `P1`, or `Deferred/Gated`). If it serves none, flag it as potential scope creep before starting.
2. **Capture the baseline BEFORE changing code:** Run the row's verify command (or mark `UNMEASURED` with reason) and record date, environment, and sample size.
3. **Define measurable done criteria:** State the exact command/metric/threshold proving completion — never "looks good" or "should be faster".
4. **Check blocker/budget boundary:** If closing the gap requires paid infra (`HA-016`), credentials (`HA-014`), legal/clinical review (`HA-007`/`008`/`024`), or prod deploy, stop and queue/reference `HUMAN_ACTIONS.md` instead of silently spending or faking green.
5. **Re-measure AFTER changing code:** Re-run the exact same command on the same scope; report before → after honestly, including noise margins or regressions.
6. **Verify no silent ratchet loss:** Confirm `ci.yml` ratchets, `check-routes-coverage.mjs`, and `check-ledger.mjs` stay green.

## Expected Output Template

```markdown
### Goal Alignment (`/project-goals`)

- **Objective served:** P0 (₹0 early-access reliability) | P1 (Safety floor) | Gated/Deferred (<HA/ADR>)
- **Subsystem metric(s):** <metric name(s)>
- **Baseline (MEASURED | UNMEASURED):** <value + date + command + sample size>
- **Target / done gate (TARGET):** <threshold + command>
- **Result after change (MEASURED):** <before -> after + pass/fail>
- **Budget / blocker check:** ₹0 clean | Blocked on <HA-xxx / founder approval>
- **Honest limits / caveats:** <localhost vs field, synthetic vs real, unverified parts>
```

## Update Protocol

1. **New measured baseline:** Record raw output in `docs/performance/BENCHMARKS.md` or `docs/eval/RESULTS.md` (and `PROGRESS.md` for gate counts), then update the matching row here with the new date and source link.
2. **Changed target or priority:** Never lower a target or rewrite the P0 North Star silently. Draft an ADR proposal (or `HUMAN_ACTIONS.md` update if spend/legal), get founder approval, then update this `SKILL.md` and `./evals/cases.md`.
3. **Closed `HA` blocker:** Only flip a row from `BLOCKED` after verifying the real evidence (e.g., CI run ID, revocation confirmation, or signed review in `HUMAN_ACTIONS.md`).

## Validation & Evaluation

- Before finalizing any status report or milestone claim, verify every cited number has `MEASURED`/`TARGET`/`BLOCKED`/`UNMEASURED`, a source file or command output, and a scope/date.
- Evaluate consistent adherence using [evals/cases.md](./evals/cases.md).
