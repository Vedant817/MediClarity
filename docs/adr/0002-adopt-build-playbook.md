# 2. Adopt the MediClarity Build Playbook as the authoritative build plan

- Status: Accepted
- Date: 2026-10-07
- Phase/Task: T0.1

## Context

The repo carried `AGENTS.md` notes referencing a historical "Agent 0–5" execution plan whose items are implemented or explicitly deferred. A new, comprehensive build plan (`MEDICLARITY_BUILD_PLAYBOOK.md`) was authored to direct autonomous agent work across 14 phases (P0–P13), with Non-Negotiables (N1–N11), an Operating Contract, phase tasks, and appendices defining the agent ledger, verifier prompts, and ADR policy. The repo had no agent ledger, no ADRs, and no CI, so autonomous work could not be resumed safely or verified.

## Decision

- `MEDICLARITY_BUILD_PLAYBOOK.md` is committed to the repo and adopted as the **authoritative build plan** for the autonomous Orchestrator. It is the source of truth for scope and rules; `docs/agent/PROGRESS.md` is the source of truth for status.
- Precedence when instructions conflict: **§1 Non-Negotiables > §3 Operating Contract > phase tasks > `AGENTS.md` > `README.md`**.
- The historical Agent 0–5 plan referenced by `AGENTS.md` is **superseded**; `AGENTS.md` is rewritten to point here (T0.2).
- The playbook's Operating Contract is followed verbatim: the autonomous loop (§3.1), the resume protocol (§3.2), the ledger files (§3.3), git discipline (§3.4), subagent roles and prompt templates (§3.5–3.6), quality gates (§3.7), phase exit reviews (§3.8), escalation rules (§3.9), and ADR policy (§3.10).

## Alternatives considered

1. **Keep the AGENTS.md Agent 0–5 plan and extend it** — why not: it lacks the eval-first ordering, the PHI hardening phases, the verifier system, and the ledger; extending it would mean rebuilding most of the playbook anyway.
2. **No playbook; decide everything ad hoc per session** — why not: multi-session autonomous work without a durable plan drifts, re-does finished work, and cannot be resumed cold (violates the playbook's own resume requirement).

## Trade-offs

- Gain: one authoritative scope/rules document, stable task IDs, verifier-driven quality gates, honest-eval-first ordering, and a stop rule that defines "done".
- Cost: process overhead (ledger upkeep, verifier rounds, ADRs); some playbook tasks are large (e.g. P3 monorepo, P7 multi-tenancy) and will take multiple sessions.

## Drawbacks / risks

- The playbook is ambitious (P0–P13). If a phase's exit criteria prove unrealistic, the Orchestrator must record the deviation in an ADR and a FINDINGS entry rather than silently skipping it (playbook §3.10 requires ADRs for any deviation).
- Verifier subagents consume tokens; budget is unlimited per the playbook, but wall-clock time is not — verifier rounds are batched and scoped to the diff.

## Reversibility (cost to undo)

High but unlikely: abandoning the playbook would orphan the ledger and 155 tracked tasks. Any such decision requires a new ADR and a human (the owner) sign-off, since the playbook is the owner's document.

## Follow-ups (tasks/findings created)

- T0.2 rewrites `AGENTS.md` to reference the playbook and aligns it with §1 Non-Negotiables.
- T0.10 baseline audit validates the playbook's "Current State" claims (§4) against the actual repo.
