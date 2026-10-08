# 3. Node runtime policy: `.nvmrc` 24, engines `>=22.13.1 <25`, type stripping, Prettier adoption

- Status: Accepted
- Date: 2026-10-09
- Phase/Task: T0.3

## Context

Tests import `.ts` sources directly (`import { normalizeLab } from "../src/lib/labs.ts"`), which requires Node's native type stripping. Unflagged type stripping landed in Node 22.18.0 / 23.6.0 / 24.x; earlier versions need `--experimental-strip-types`. The repo had no `.nvmrc`, no `engines`, and no formatter, so "works on my machine" was the only compatibility statement.

## Decision

- `.nvmrc` pins **Node 24** (verified dev runtime).
- `engines: ">=22.13.1 <25"` — the **empirically verified minimum**, measured on 2026-10-08/09:
  - Node 22.13.1 + `node --experimental-strip-types --test tests/*.test.mjs` → 152/152 pass.
  - Node 24.13.1 → 152/152 pass with the same flags.
  - Without the flag on 22.13.1 the suite fails (`ERR_UNKNOWN_FILE_EXTENSION: ".ts"`).
- The `test` script passes `--experimental-strip-types` so a single command works on both supported lines.
- **Prettier 3.x adopted** with `eslint-config-prettier`, minimal config (`printWidth: 100`, double quotes, semicolons, `trailingComma: all`, `endOfLine: auto`). A one-time repo-wide formatting pass (`style: apply prettier`, commit 445b0c9) is recorded in `.git-blame-ignore-revs` so `git blame` skips it. `npx prettier --check .` is a CI job.
- `.gitattributes` (`* text=auto eol=lf`) pins canonical LF in the repo; `endOfLine: auto` keeps local CRLF checkouts (Windows `core.autocrlf=true`) from producing spurious violations.

## Alternatives considered

1. **Require Node 24 only (`engines: ">=24"`)** — why not: excludes contributors on 22 LTS for no technical reason; the flag makes 22.13.1 first-class. Rejected as unnecessarily restrictive; pinning is still visible via `.nvmrc`.
2. **Add `"type": "module"` to silence the `MODULE_TYPELESS_PACKAGE_JSON` warnings** — why not: changes module interpretation for every `.js` file and risks Next.js config loading; the warning is harmless and informational.
3. **Transpile tests with tsx/ts-node instead of Node type stripping** — why not: adds a runtime dependency and a second test execution path; native stripping is stable at the pinned versions and keeps `npm test` dependency-light.
4. **ESLint + Prettier only via editor plugins (no committed config)** — why not: unenforceable; CI cannot check formatting.

## Trade-offs

- Gain: reproducible runtime, enforced formatting, `git blame` stays meaningful, CI is fully self-contained.
- Cost: `--experimental-strip-types` prints an experimental warning on older lines; the `<25` ceiling forces a review before Node 25 (where the flag may be removed).

## Drawbacks / risks

- Node 25+ may remove the flag; then `engines`/test-script need an update (follow-up when Node 25 LTS lands).
- Prettier drift can creep in if the `format` CI job is skipped; CI enforces it on every PR.
- Windows checkouts keep CRLF on disk (LF in git); contributors must not fight `core.autocrlf`.

## Reversibility (cost to undo)

Low. Bumping `engines`/`.nvmrc` and dropping the flag is two lines; un-adopting Prettier means reverting the style commit via the ignore-revs entry for blame and deleting the configs (the provider code itself is untouched).

## Follow-ups (tasks/findings created)

- T0.4 CI consumes `.nvmrc` and `prettier --check`.
- T0.7 dependency hygiene records the exact-pin policy for security-sensitive packages (next, postcss, sharp — see ADR-0004).
