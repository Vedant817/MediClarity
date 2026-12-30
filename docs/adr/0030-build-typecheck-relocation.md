# ADR-0030: Build-time typecheck relocated to pre-commit + CI gates

- Status: Accepted
- Date: 2026-12-25
- Phase/Task: 100x optimization sprint (post-v1.0.0, session 14 addendum)

## Context

Cold production build profiled at 88 s originally: compile 35 s,
lint+types 17 s, page-data 7 s, static-gen 5 s, finalize ~3 s,
build traces 16 s. After shipping optimizePackageImports (compile
~31.5 s mean) and parallel server compiles/traces (totals
63/64/66 s), the lint+types phase remained the largest serial
block. Diagnostic toggle builds (measured, reverted) split it:
ESLint-in-build ≈ 3–5 s, typecheck-in-build ≈ 12–14 s.

## Decision

Set `typescript.ignoreBuildErrors: true` in next.config.ts —
relocating, not removing, the type gate. Evidence the gate remains
enforced without the in-build duplicate:

- Pre-commit hook (`scripts/agent/git-hooks.mjs`) runs gitleaks +
  lint-staged (eslint --fix) + FULL `npm run typecheck` + full unit
  tests on every commit. A type error cannot be committed through
  the normal path.
- CI has a dedicated `typecheck` job (`tsc --noEmit`) independent
  of the build job.
- The documented local gate sequence (AGENTS.md) runs typecheck
  explicitly before every commit.

Build-time ESLint is intentionally retained: lint-staged covers
only staged files, while build lint covers the whole tree at
pre-push time (the pre-push hook runs only `npm run build`).

Measured effect (cold builds, rm -rf .next, this machine):
63/64/66 s → 53/55 s. First Load JS byte-identical on all routes
(landing 115 kB, shared 103 kB). Standalone `npm run typecheck`
exits 0 on the current tree — the relocation loses nothing today.

## Tradeoff accepted

`next build` alone no longer fails on type errors; a developer
bypassing hooks (`--no-verify`) and pushing would only be caught
by the CI typecheck job post-push. Same residual risk profile as
every other CI gate while branch protection (HA-001) is unenforced.
If HA-001 lands, the tradeoff disappears entirely (CI becomes
merge-blocking). Revisit if pre-commit typecheck is ever dropped.
