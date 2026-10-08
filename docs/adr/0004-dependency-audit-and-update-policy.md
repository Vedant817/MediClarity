# 4. Dependency update and audit policy: Renovate + exact pins for security-sensitive packages

- Status: Accepted
- Date: 2026-10-09
- Phase/Task: T0.4

## Context

T0.4 requires a green `npm audit --omit=dev --audit-level=high` job (justified exceptions documented in an ADR). At task start the audit reported 4 vulnerabilities (2 high): `sharp <0.35.5` (CVE-2026-96889 via librsvg, transitive through `next`), `source-map-js 1.0.0–1.2.1` (event-loop DoS, transitive through `postcss` → superseded in 1.2.2+), plus `next` cache-poisoning (moderate) and `dompurify` (low). The repo had no update automation and used caret ranges for everything, including security-sensitive packages. A blanket `npm audit fix` was tried and reverted: it re-resolved ~2,290 lockfile lines and pulled `agents`/`@modelcontextprotocol/*` into a vulnerable range whose only fix is a breaking downgrade.

## Decision

- **Fix within semver instead of force-upgrading**: `next` `^15.4.6`→**15.5.27** (exact pin), `postcss` `^8.5.3`→**8.5.29** (exact pin), and an npm `override` `"sharp": "^0.35.5"` so transitive sharp resolves to the patched release. Audit result: `npm audit --omit=dev --audit-level=high` now exits 0; the remaining `dompurify` finding is **low** (below the gate) and tracked for the next patch bump.
- **Exact pins for security-sensitive packages** (`next`, `postcss` via overrides; security-sensitive deps pinned exactly in T0.7 instead of carets) — supply-chain drift control (playbook L-27). Non-security packages keep carets.
- **Renovate** (`renovate.json`, chosen over Dependabot): grouped weekly minor/patch PR, `rangeStrategy: pin` (preserves exact pins in app code), security-relevant packages (`next`, `sharp`, `postcss`) split into individual fast-track PRs, vulnerability alerts labeled `security` with top priority, timezone Asia/Kolkata, runs before 6am Monday.
- **Never `pull_request_target`** in workflows (per T0.4 Verify); CI needs no secrets except the automatic `GITHUB_TOKEN` for gitleaks/CodeQL.

## Alternatives considered

1. **Dependabot** — why not: weaker update grouping and `rangeStrategy` control for this layout; Renovate's pin strategy matches the exact-pin policy directly. Dependabot config can still be added later if Renovate is disabled.
2. **Blanket `npm audit fix` / `--force`** — why not: re-resolved thousands of lines and surfaced a breaking `agents@0.20.0` downgrade that affects the voice stack (`@cloudflare/voice` → `agents`); force may break the app silently. Non-breaking semver fixes only, by hand, with gates re-run.
3. **Allowlist + `continue-on-error` for audit findings** — why not: hides new highs; the plain command is green now, so no allowlist machinery is needed.
4. **npm `overrides` for everything (all transitive pins)** — why not: maximal drift resistance but locks us out of patch updates and invites conflicts; pinned only where the audit demanded it (`sharp`).

## Trade-offs

- Gain: audit job green without masking; exact pins on the framework toolchain; weekly routine updates arrive as a single reviewable PR; security bumps fast-tracked.
- Cost: exact pins mean Renovate PRs are the only update path (that is the intent); `sharp` override applies to all consumers of sharp (only `next` here).

## Drawbacks / risks

- Pinned `next` will drift from latest until Renovate's weekly PR; the pin is intentional but must actually be reviewed (Renovate PRs land in the founder's queue).
- `postcss` exact pin could conflict with a future Tailwind v5 requirement; recorded here so the next person knows why it is exact.
- The remaining low-severity `dompurify` advisory is unpatched until a patch-level release lands; revisited each Renovate week.

## Reversibility (cost to undo)

Low. Revert `package.json` pins/overrides to carets and re-run `npm ci`; delete `renovate.json` (no code depends on it). Audit policy can tighten to `--audit-level=moderate` later.

## Follow-ups (tasks/findings created)

- T0.7 dependency hygiene: full depcheck/knip pass, remaining exact-pin list, ADR for the UI kit consolidation.
- HA-001 (branch protection) should require the CI checks by their **check-run names** (job `name:` where set, else job ID): `lint`, `typecheck`, `test`, `build`, `audit`, `format`, `secrets`, `voice test + typecheck`, `analyze (javascript-typescript)`.
