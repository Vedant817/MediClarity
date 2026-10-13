# 6. Local Git hooks with pinned tools and staged secret scanning

- Status: Accepted
- Date: 2026-10-13
- Phase/Task: T0.5

## Context

The playbook requires Husky, lint-staged, commitlint, and a staged gitleaks gate. Local Windows and Linux workflows must use installed tools without downloading missing packages during a commit. Linked worktrees may resolve tools from the main checkout. Independent CI checks remain required because local hooks can be bypassed.

## Decision

- Pin Husky 9.1.7, lint-staged 16.4.0, commitlint CLI and conventional config 21.2.3. All four packages report MIT licenses in their versioned npm metadata, checked 2026-10-13. Lint-staged 17.6.0 was rejected because its minimum Node 22.22.1 contradicts the supported 22.13.1; 16.4.0 requires Node >=20.17. Commitlint requires >=22.12.0 and Husky >=18. The install also updates shared loaders jiti 2.4.2 to 2.6.1 and yaml 2.9.0 to 2.9.1. YAML is also consumed by production `agents`, so this includes a production transitive patch; direct application package versions do not change.
- `prepare` activates Husky and tolerates its absence so `npm ci --omit=dev` still succeeds (`husky || exit 0`): a production-only install has no devDependencies, and a failing `prepare` would break that path for no safety gain. Keep small hook entrypoints and a shared Node runner that resolves installed binaries directly, including linked-worktree dependencies. Never let hook execution download a missing tool.
- Hooks are active only where `.husky/_` exists. That directory is generated, not committed, so **each linked worktree must run `npm ci --legacy-peer-deps` (or `npm run prepare`) once before committing there**; otherwise Git runs no hook and commits are un-gated, silently. `npm run hooks:doctor` verifies both `core.hooksPath` and the existence of the directory it points at, because the config value alone is also set in the broken state. The repo's one-branch-per-task plus worktree model makes this the normal path for builders, so the doctor is the documented pre-commit-in-worktree check.
- Pre-commit runs lint-staged on staged files only, which is deliberately narrower than the `npm run lint` full-tree gate. A pre-existing lint error in an untouched file therefore does not block a commit; CI's `lint` job still runs `eslint src scripts` over everything, so nothing escapes the merge.
- Local merges pass through `commit-msg` and therefore need a scope: use `merge(T0.5): …` (the scope is the task ID). Earlier merge commits (`merge: T0.5 …`) were created while `core.hooksPath` pointed at a missing directory and so ran no hook at all — the exact silent bypass this ADR now guards against. `pre-merge-commit` and `prepare-commit-msg` remain uninstalled, so merged content is still covered by CI's full-history `secrets` job and by the verifier diff review on every task merge.
- Pre-commit scans the staged diff with gitleaks, redaction, and verbose output before invoking any formatter or other gate, so a blocked commit names the file, line, and rule without printing the value. Then run lint-staged, typecheck, and tests. A scanner execution error, signal, or nonzero result blocks the commit.
- Only an absent local gitleaks binary may warn loudly and skip scanning, as explicitly required by T0.5. Missing binaries in CI fail closed. This is a local convenience exception; it does not weaken the independent CI scanner.
- The single real-scanner Git integration test may skip locally when the executable is absent, otherwise it would make the mandated warning-and-skip behavior fail through `npm test`. This is the explicit ADR exception to the no-skipped-tests rule. The same test must fail, never skip, if the binary is absent in CI. All mocked fallback/gate tests and actual Husky commit-message wiring tests remain unconditional.
- Run lint-staged tasks sequentially so ESLint fixes finish before Prettier formats overlapping files. Scope ESLint to existing source/script files and format supported staged files.
- Commit-msg validates Conventional Commits. Add the playbook's `merge` and `security` types to the conventional type allowlist. Keep other conventional checks enabled.
- Pre-push builds. P1 adds eval smoke later; the current hook does not claim that future check exists.
- CI's test job installs the pinned scanner because real rejection tests exercise actual Git hooks and must not silently skip when the tool is absent.

## Alternatives considered

1. Shell-only hooks invoking npx: shorter, but Windows command wrappers and implicit downloads make execution harder to control.
2. Ban commits when gitleaks is absent locally: stronger locally, but conflicts with the task's explicit warning-and-skip instruction.
3. Parallel ESLint/Prettier tasks: faster, but both can edit the same staged file; sequential tasks avoid that race.

## Trade-offs

Every commit runs the typecheck and full unit suite. Every push builds. These cost time but provide the requested local gate. Worktree fallback makes isolated builders usable without copying all dependencies.

## Drawbacks / risks

Git hooks are local and bypassable; branch protection and independent CI are still necessary. Some Git GUIs omit Node or scanner PATH entries; the runner reports missing tooling. Historical credential revocation remains separate from scanner success (ADR-0005).

## Reversibility

Remove the hook entrypoints and prepare script, uninstall the four dev dependencies, and unset `core.hooksPath` locally. No patient data or production configuration changes are involved.

## Follow-ups

- T0.4/HA-001: hosted CI evidence and required-check protection.
- T0.7: dependency hygiene, including worker production audit findings.
- P1: add eval smoke to pre-push when the harness exists.
