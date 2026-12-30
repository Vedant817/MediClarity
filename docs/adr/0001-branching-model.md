# 1. Branching model: phase branches, task branches, `--no-ff` merges

- Status: Accepted
- Date: 2026-10-07
- Phase/Task: T0.1 (playbook §3.4)

## Context

MediClarity is built by an autonomous Orchestrator agent over many sessions with parallel Builder and Verifier subagents. We need a git discipline that (a) keeps `main` always green (N8), (b) lets independent tasks proceed in parallel without collisions, (c) makes phase boundaries and releases explicit and auditable, and (d) never destroys work. The repo previously had only ad-hoc branching (`main`, `vedant`, `backup/main-before-remaining-merges`).

## Decision

- **One branch per phase**: `phase/p<N>-<slug>` (e.g. `phase/p0-bootstrap`), cut from `main`.
- **One branch per task**: `task/T<N>.<m>-<slug>`, cut from the phase branch. Parallel Builders each work in their own `git worktree` (`../mc-wt/T<N>.<m>`) on their task branch.
- **Task → phase**: `git merge --no-ff` after the task's gates are green.
- **Phase → main**: `git merge --no-ff` only after the Phase Exit Review passes and the full gates are green on the merge result.
- **No squash merges, no rebases of pushed branches, no force-push to `main` or `phase/*`.** Destructive operations are forbidden unless an ADR justifies them and nothing unmerged is lost.
- **Commits**: Conventional Commits with a scope where useful (`feat(ingest): …`, `fix(labs): …`, `docs:`, `chore:`, `security:`, …), one logical change per commit, task ID in the body (`Refs: T2.3`), `BREAKING CHANGE:` footers for API/schema changes.
- **Tags**: annotated tags at each phase merge to main: P0 `v0.2.0`, P1 `v0.3.0`, … P12 `v0.14.0`, final audit `v1.0.0`; `package.json` version bumped in the same merge.
- **Clean tree always**: no uncommitted work at the end of a loop iteration; generated artifacts are committed deliberately (e.g. the OpenAPI spec) or gitignored.
- **Pushing**: phase branches and tags are pushed after each merge **if** origin credentials are configured (HA-002); the agent never configures credentials itself.

## Alternatives considered

1. **Trunk-based development with squash merges** — why not: loses task/phase granularity and review history; makes multi-session autonomous work harder to audit and resume; conflicts with the playbook's audit requirements.
2. **GitHub Flow (feature branches only, no phase branches)** — why not: phases gate on exit criteria (eval baselines, verifier sweeps, tags); a phase branch gives a stable integration point for the Phase Exit Review and its tag.
3. **Rebase-based linear history** — why not: the playbook forbids rebasing pushed branches; rebases rewrite shared work and risk losing subagent commits during long autonomous runs.

## Trade-offs

- Gain: explicit audit trail, safe parallelism via worktrees, clean resume after interruption (`git log`, merge commits carry context), tagged releases per phase.
- Cost: more branches to keep tidy; merge commits add noise; worktrees consume disk.

## Drawbacks / risks

- Many long-lived branches can drift; mitigated by merging tasks into the phase branch quickly and by the resume protocol (§3.2) pruning stale worktrees.
- Tags on merge commits mean a tag's content equals the reviewed merge result — good; but a bad merge must be fixed with a new commit, never a re-tag (delete-and-retag only with an ADR).

## Reversibility (cost to undo)

Low. Branch layout is metadata; moving to trunk-based later requires no data migration, only discipline change, and would itself be recorded in a new ADR superseding this one.

## Follow-ups (tasks/findings created)

- T0.4 wires CI checks that branch protection (HA-001) will require.
- T0.5 adds commitlint + husky hooks enforcing Conventional Commits.
- Playbook §3.2 resume protocol references this model.
