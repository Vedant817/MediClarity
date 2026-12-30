# ADR-0015: Startup-run operating contract and model routing

- Status: Accepted
- Date: 2026-12-11
- Phase/Task: P0 governance; Startup Run [1/7] (7-part goal series)

## Context

The founder (solo) runs MediClarity through a 7-part queued `/goal` series
("Startup Run" [1/7]-[7/7]) that supersedes earlier goals in the thread. The
series demands parallel builders, independent verification, model rotation on
rate limits (never stop because one model is unavailable), bold reversible
decisions recorded as ADRs instead of asking the founder, and escalation to
`docs/agent/HUMAN_ACTIONS.md` only for real money, legal/compliance sign-off,
live credentials, production deploys touching real patient data, or external
communications.

Named routing from the goal text:

- Orchestrator: Muse Ember 1.1 (`meta/muse-ember-1.1`, variant `max`)
- Builders: Muse Ember 1.1 Free and SubQ Savant 1.4 Free
  (`opencode/subq-savant-1.4-free`, for long-context audits and large refactors) — **large-refactor assignment superseded by the Amendment** (beta tier: read-only audits)
- Hard Reviewer / System-Design Critic / Red Team: Grok 4.7 (`xai/grok-4.7`,
  `xhigh`), plus built-in subagents, CodeRabbit CLI, and static/security tools

Availability was verified live on 2026-12-11 (`orchestrator_capabilities` +
model search): the parent session inherits `meta/muse-ember-1.1` at variant
`max`; `opencode/opencode/muse-ember-1.1-free` is `active` with variants up to
`max`; `opencode/subq-savant-1.4-free` is `beta` (free); `xai/grok-4.7` is
`active` including the `xhigh` variant. Playbook §1 non-negotiables outrank
any goal text where they differ (non-diagnostic product, no invented
ranges/LOINC, disclaimers everywhere, PHI only to allowlisted processors with
self-hosted open-weight as the target, free-tier product, no fabricated
metrics).

## Decision

1. **Routing.** Orchestrator = `meta/muse-ember-1.1` (`max`). Builders =
   `opencode/opencode/muse-ember-1.1-free` (default) and
   `opencode/subq-savant-1.4-free` (long-context audits, large refactors).
   Hard reviewer / system-design critic / red team = `xai/grok-4.7` (`xhigh`),
   supplemented by built-in subagents and static/security tooling.
2. **Rotation, never stop.** On rate limit or unavailability, fall back to the
   next named model in the same role, then to built-in subagents. Record any
   substitution in the session summary in `PROGRESS.md`.
3. **Per-task gauntlet.** Parallel builders with explicit file allowlists in
   isolated worktrees (playbook §3.5: hot files — `package.json`, lockfile,
   `env.ts`, middleware, CI — are orchestrator-only). Then three fresh-context
   verifiers (Technical, Product/Clinical, System-Design) given the spec and
   diff only, running commands themselves; plus 2-3 harsh real-user QA passes
   (mobile viewport, Slow 4G, low-end CPU throttle) filing to `FINDINGS.md`.
4. **Done means:** builders finished + all verifiers PASS + findings
   fixed or ADR'd + benchmarks recorded + real-user journey verified +
   committed and pushed green. Session checkpoints go to `PROGRESS.md`.
5. **Decision rights.** The orchestrator makes bold reversible decisions and
   records them as ADRs. Escalation is only for the five `HUMAN_ACTIONS.md`
   categories — which includes GitHub repo settings that block required CI
   checks (the HA-001 branch-protection precedent; see HA-013).

## Alternatives considered

1. Single-model marathon with self-review — why not: every verifier round in
   `FINDINGS.md` history caught defects the builder's own tests missed
   (auth-bypass e2e, silent no-hook worktrees, boot-gate non-fatality).
   Independent fresh-context verification is the control that works.
2. Ask the founder to choose per decision — why not: the mandate forbids it
   for reversible choices; it serialises a solo-founder loop on reversible
   detail. Irreversible or regulated choices still escalate (HA queue).
3. Built-in subagents only — why not: the named cross-provider models are
   verified available today; model diversity is the point of the routing.
   Built-ins remain the documented fallback, not the default.
4. Hard-pin exact provider/model IDs in code or CI — why not: free/beta tiers
   churn (today's builder ID is literally `opencode/opencode/...`). Routing
   is execution practice, re-verified per session, never a runtime dependency.

## Trade-offs

Gains: parallel throughput across independent scopes; verification diversity
(bug-hunting, clinical/product, and architecture lenses disagree productively);
resilience when any one provider rate-limits. Costs: delegate overhead;
quality variance from one `beta` builder model (mitigated by the verifier
gauntlet and full gates on every merge); reviewer token spend on
`xai/grok-4.7` xhigh (paid per token — reserve xhigh for reviews and red-team
passes, not routine work).

## Drawbacks / risks

- A builder model can produce plausible-but-wrong code. Mitigation: nothing
  merges without lint/typecheck/tests/build green plus verifier PASS.
- Model IDs and availability drift between sessions. Mitigation: re-run the
  capability/model check at boot (as done 2026-12-11) and record actual IDs.
- Verifier false-PASS under time pressure. Mitigation: verifiers must run
  commands and file `FINDINGS.md` rows; a PASS with no reproduced evidence is
  treated as no review.

## Reversibility (cost to undo)

Near zero for the practice itself. (**Superseded by the Amendment below**: spend and landed outputs are not reversible.) Routing is session practice recorded here and in `PROGRESS.md`; no
product code, schema, or vendor contract depends on it. Undo = supersede this
ADR. The only durable artifacts are the records it produces (ADRs, findings,
benchmarks), which remain valuable under any routing.

## Follow-ups (tasks/findings created)

- Startup Run [1/7] ledger sync commit (PROGRESS/FINDINGS/HUMAN_ACTIONS/
  FEATURES/TODO) following `48a904d`.
- HA-013: disable CodeQL default setup (blocks the required
  `analyze (javascript-typescript)` check; F-SU-02).
- First tasks executed under this routing: verifier sign-off rounds for
  T6.3/T6.5/T6.6, then T1.4 (golden-set growth) and T2.1 (threat model).

## Amendment (2026-12-11, gauntlet findings F-SU-08)

The first gauntlet run under this ADR returned two FAILs on the very
commits that introduced it. Corrections, binding from this amendment:

- **Exact delegate IDs.** Execute via `providerInstanceId: opencode` with
  models `opencode/muse-ember-1.1-free`, `opencode/subq-savant-1.4-free`,
  and `xai/grok-4.7` (variant `xhigh`). The catalog id `xai` is NOT a
  registered delegate instance ("Provider instance xai is not
  registered"); grok runs through the opencode instance. IDs were
  verified 2026-12-11 via capability/model search; re-verify per session
  and record the executed model in PROGRESS.md.
- **Ordered fallback per role:** named model -> same-family active/free
  variant -> built-in subagents. Record every substitution.
- **Beta-tier builders** (`subq-savant` beta) are restricted to read-only
  audits. Never large refactors or hot-file-adjacent code without a
  named-model builder or a delta re-check.
- **PASS validity:** a verifier PASS counts only if it cites commands and
  output. PASS-WITH-MINORS requires the minors filed in FINDINGS.md with
  owners. The merge rule is evidence, not the word PASS.
- **Reversibility corrected:** the routing practice is reversible;
  spend already incurred and outputs already landed are not. Strike
  "near-zero" for decision outputs. Reserve `xhigh` for critic/red-team
  passes and keep sessions bounded.
- **Free-tier product** is a goal-mandate constraint (#1 of the Startup
  Run), not a playbook section-1 non-negotiable (N1-N11 contains no such
  rule). The earlier wording conflated the two.
- **Repo-settings escalations** (e.g. CodeQL default setup) are tracked
  as category "credentials (repo setting)". Try the documented API verb
  first (PATCH for default-setup changes) before escalating a UI step.
