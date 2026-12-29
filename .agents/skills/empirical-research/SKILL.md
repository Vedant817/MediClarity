---
name: empirical-research
description: >-
  MediClarity's pre-implementation research and empirical validation workflow
  that checks new ideas, feature requests, architecture changes, vendors,
  models, and optimization hypotheses against /design-principles and
  /project-goals before any code is written. Use when evaluating a new feature
  or product idea, proposing a library/model/provider change, scoping a non-bug
  task, claiming a hypothesis or speedup, or explicitly invoked as
  /empirical-research.
---

# MediClarity Empirical Research

> **Status:** Active (founder-approved 2026-12-29).  
> **Purpose:** Prevent assumption-driven builds, glossy bloat, safety
> regressions, and unverified rewrites by validating ideas empirically against
> `/design-principles` and `/project-goals` **before** implementation starts.

## Triggers

**Activate when:**

- Explicitly invoked as `/empirical-research`.
- The user or agent proposes a new feature, UX capability, `P10` expansion item, vendor/model/provider swap, runtime dependency, or performance/accuracy optimization.
- A task relies on external behavior (APIs, SDK versions, model availability, regulatory/clinical claims, mobile OS quirks) not yet verified in this repo.
- A bug root cause is uncertain and multiple hypotheses compete.

**Do NOT activate for:**

- Trivial, unambiguous local fixes (typos, single-line null guards) where the cause and fix are already proven in code/tests.

## Core Rule: Evidence Before Assumptions

Rank every claim using the evidence ladder (inspired by `docs/quality/INVARIANTS.md`):

1. **`EXHAUSTIVE` / `PROPERTY`:** Bounded exhaustive enumeration or `fast-check` property test.
2. **`MEASURED` / `REPRODUCED`:** Live command output, spike/POC result, benchmark A/B (accounting for 2–3× Windows machine noise per `BENCHMARKS.md`), or verified runtime behavior on web/emulator.
3. **`PRIMARY_SOURCE`:** Official vendor/framework docs, RFCs, actual source file read in this session, or live API response with version + date.
4. **`INFERRED`:** Logical deduction from code/docs — **must be labeled as inferred and verified before treating as fact.**
5. **`UNKNOWN` / `GAP`:** No evidence yet — **do not build on top of an unverified assumption; run a spike, check docs, or ask.**

## Risk-Tiered Evidence Bar (Before Implementation Starts)

Matches your chosen policy:

| Change class                                                                         | Required evidence gate before coding                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Tier A · Trivial UI / copy / small fix**                                           | Repo grep/read confirming existing behavior and zero duplication + scoped test plan (no external research required unless behavior is uncertain).                                                                                                                                                                                                                                                                                                                                                                                |
| **Tier B · New feature / architecture / dependency / model / vendor / optimization** | ALL of the following: (1) **Baseline measurement or small spike/POC** proving feasibility and need; (2) **`N1–N11` clinical/safety + `DATA_FLOW_POLICY.md` processor/egress check**; (3) **`ADR-0016` wedge vs secondary flag declaration**; (4) **Cost / ₹0 free-tier impact** (`HA-016` check); (5) **Rollback / reversibility plan**; (6) **Primary-source/official-doc citations** for every external API, model ID, limit, or license; (7) **Goal alignment** tying to `/project-goals` (`P0`/`P1` or flagged as deferred). |
| **Tier C · Clinical / regulated / `P10` expansion / paid spend**                     | Everything in Tier B **plus** explicit founder approval (`HUMAN_ACTIONS.md` / ADR draft), legal or clinical review dependency check (`HA-007`/`008`/`017`/`021`/`023`/`024`), and red-team/eval coverage plan before enabling any flag.                                                                                                                                                                                                                                                                                          |

## Step-by-Step Workflow

1. **State the hypothesis & problem:** Write one falsifiable sentence ("Doing X will improve metric Y on surface Z from baseline B to target T without violating N1–N11"). If you cannot state what evidence would _disprove_ the idea, refine it first.
2. **Search existing repo & prior ADRs first:** Check `docs/adr/`, `docs/agent/FINDINGS.md`, `docs/research/`, `docs/performance/BENCHMARKS.md`, and `src/` so you do not re-propose already-rejected options (e.g., Ollama `ADR-0046`, direct client Gemini/OpenAI WebSocket `ADR-0050`, continuous 1 FPS streaming `ADR-0050`, combined PII regex `BENCHMARKS.md`, `anomalyco/blood` `ADR-0042`).
3. **Classify the tier (`A` / `B` / `C`) and check approval gates** against `/design-principles` (new deps, DB schemas, UI tokens, ADRs/deferrals, AI/safety prompts, feature flags, pushing to `main`, money/legal/creds/prod-PHI/external comms).
4. **Gather empirical evidence:**
   - Read local files/tests/configs directly — never rely on memory.
   - Verify external model IDs, SDK versions, pricing/free-tier quotas, and deprecations against primary sources (e.g., official docs or live read-only probe) — never invent or trust stale blog posts.
   - For optimizations or novel flows, run the smallest throwaway spike or A/B measurement (record machine, date, n, and noise floor) without mutating app code/config prematurely.
5. **Cross-check `/design-principles` & `/project-goals`:**
   - Does it protect the wedge and stay behind a kill-switch flag if secondary?
   - Does it fail closed on `N1–N11` and keep zero unnecessary PHI persistence/egress?
   - Does it serve `P0` (₹0 early-access reliability) or `P1` (safety floor)?
   - Can it be enforced via type/API/lint/test rather than prose?
6. **Issue a clear recommendation (never "build everything"):**
   - **`GO`** — all tier evidence met and within independent authority.
   - **`GO-WITH-APPROVAL`** — evidence met, but blocked on one or more founder-approval gates (list exact asks).
   - **`SPIKE-FIRST`** — critical `UNKNOWN` remains; propose the smallest reversible experiment.
   - **`NO-GO` / `DEFER`** — violates `N1–N11`, fails cost/₹0 gate (`HA-016`), duplicates an existing rejected ADR, or lacks measurable value. Record the trigger that would reopen it.
7. **Feed validated learnings back:** If research yields a durable principle shift, benchmark, or rejected path, invoke the Update Protocol of `/design-principles` and/or `/project-goals` (draft ADR / `BENCHMARKS.md` / `evals/cases.md` update — awaiting approval where required).

## Expected Output Template

```markdown
### Empirical Research Brief (`/empirical-research`)

- **Idea / Request:** <summary>
- **Falsifiable hypothesis:** <X improves Y on Z; disproven if ...>
- **Tier:** A | B | C
- **Prior repo art checked:** <ADRs, docs, code paths, rejected alternatives>
- **Evidence gathered:**
  | Claim | Evidence level | Source / command / date | Verified? |
  | ----- | -------------- | ----------------------- | --------- |
- **Safety & Data-Flow check:** N1–N11 impact + data classes (D0–D5) + processor/egress (`DATA_FLOW_POLICY.md`)
- **Wedge & Flag status (`ADR-0016`):** Core wedge | Secondary (`FEATURE_*` flag)
- **Cost & ₹0 gate:** ₹0 impact | Paid (`HA-016` blocker) + quota/rate limits
- **Goal alignment (`/project-goals`):** P0 | P1 | Deferred/Gated + baseline vs expected delta
- **Reversibility & rollback plan:** <how to undo cleanly in <1 commit or flag flip>
- **Approval gates triggered (`/design-principles`):** None | <exact founder asks>
- **Verdict:** GO | GO-WITH-APPROVAL | SPIKE-FIRST | NO-GO / DEFER
- **Next concrete step:** <smallest verified step>
```

## Update Protocol

Update this skill when a research failure (e.g., stale API/model assumption, missed rejected ADR, noisy single-run benchmark) exposes a missing check:

1. Cite the concrete incident/finding (`FINDINGS.md` or ADR).
2. Add the minimal missing check to the Workflow or Evidence table — avoid bloated checklists.
3. Add a matching evaluation case to [evals/cases.md](./evals/cases.md).
4. Request founder approval before finalizing changes to this `SKILL.md`.

## Validation & Evaluation

- Before issuing `GO` or `GO-WITH-APPROVAL`, confirm **zero** `UNKNOWN` rows remain on load-bearing claims (safety, auth, pricing/free-tier quota, model ID availability, schema compatibility).
- Evaluate consistent adherence using [evals/cases.md](./evals/cases.md).
