# 7. Dependency hygiene: verified removals, explicit devDependencies, knip as the gate

- Status: Accepted
- Date: 2026-10-13
- Phase/Task: T0.7

## Context

The dependency list had accumulated: two UI frameworks (MUI with Emotion, and shadcn/Radix), two OCR SDKs (`@mistralai/mistralai` and `mistral-ts`), the raw `mongodb` driver next to Mongoose, and several Radix/utility packages no longer referenced. Three type-only imports (`unified`, `mdast`, `three-stdlib`) resolved only because transitive packages happened to hoist them, so any dependency bump could break type resolution at build time with no manifest signal. There was no gate to catch this class of drift.

## Decision

- **Removed, each verified to have zero references in `src/`, `scripts/`, and `tests/`:** `@mui/material`, `@mui/lab`, `@emotion/react`, `@emotion/styled`, `@radix-ui/react-toast`, `mistral-ts`, `mongodb`. The surviving UI kit is **shadcn/ui on Radix**, already the dominant pattern in `src/components/ui/`. The surviving OCR SDK is `@mistralai/mistralai`. Mongoose is the only MongoDB client.
- **Measured bundle impact:** both numbers were measured on the T0.7 branch, before and after the removals, with `next build` and no `.env` changes in between. `First Load JS shared by all` stayed at 103 kB, `/dashboard/upload` stayed at 136 kB, and `/dashboard/reports` moved 258 kB -> 260 kB. An earlier commit message attributed that +2 kB to the T0.6 environment refactor; that attribution was not supported by the measurements taken at the time and is corrected here. The change is small, is not explained by removing packages, and is carried as V-DEP-01 rather than explained away.
- **Declared explicitly what only worked by hoisting:** `unified`, `three-stdlib`, and `@types/mdast` are now exact-pinned devDependencies. `mdast` ships no runtime code and is type-only, so `@types/mdast` is the correct entry.
- **Pinned exact versions** for security-sensitive and unversioned-by-nature tooling: `knip`, `depcheck`, `unified`, `three-stdlib`, `@types/mdast`. This extends ADR-0004's pin policy to the new tooling.
- **`npm run deps:check` is knip only**, scoped to `--include files,dependencies,unlisted,unresolved` so the gate fails on real dependency problems. Two deliberate exclusions: `exports` (this codebase exports domain functions from `src/lib` for tests and callers; knip cannot see the dynamic-import and re-export paths, so an `exports` gate would be pure noise) and `configuration hints` (advisory, exit 0). `depcheck` remains as `npm run deps:check:advisory`, a second opinion that never blocks the gate; it cannot distinguish type-only imports from runtime ones and flags transitively hoisted packages as missing.
- **knip is configured in `package.json`**, not a separate config file, so the ignore lists live next to the manifest they justify. Each ignored item has a reason: tools invoked from configs (`eslint-config-next`, `tailwindcss`, `lint-staged`, `eslint-config-prettier`), hooks that load them indirectly (`@commitlint/*`, `@types/react-speech-kit`), shadcn primitives that are part of the installed kit but currently unrendered (`@radix-ui/react-progress`, `react-calendar`, `tw-animate-css`), and worker-package resolution (`vitest`).
- **Cross-package resolution is documented, not enforced:** `vitest` is declared in `cloudflare/voice-agent/package.json` and `gitleaks` is a system binary. knip reports both as "unlisted" from the root; they are in the ignore list with that reason rather than duplicated into the root manifest.

## Alternatives considered

1. **Remove the unused shadcn primitives too** — why not: they are part of the installed kit (`components.json` references no packages at all, so it is not the reason) and removing them means reinstalling later. They are recorded as a cleanup finding instead, with the honest caveat that suppressing `react-calendar` and `@radix-ui/react-progress` keeps four dead components alive until that cleanup runs.
2. **Use only depcheck** — why not: it cannot distinguish type-only imports from runtime ones and flags transitively hoisted packages as "missing", which would have produced false positives on the three unified/three-stdlib imports. knip as primary avoids that.
3. **Pin every dependency exactly** — why not: it would freeze legitimate patch updates; ADR-0004's Renovate `rangeStrategy: pin` already produces exact pins in the lockfile for apps, and T0.4 handles the update flow.
4. **A separate `knip.json`** — why not: the ignore lists only make sense next to the dependency block they qualify; one file to read instead of two.

## Trade-offs

- Gain: a smaller attack and upgrade surface, a build that no longer depends on hoisting luck, and a gate that fails when a dependency is added without being used or a used package is removed from the manifest.
- Cost: knip's ignore lists need updating as the kit changes; a false negative is possible if something is ignored carelessly. Each entry has a stated reason so a reviewer can challenge it.
- Removing MUI/Emotion is a visible change in the installed tree even though no code referenced them; any contributor with a stale local install will see the removal on the next `npm ci`.

## Drawbacks / risks

- The unused primitive components are dead code, not dead dependencies; knip's `ignore` list keeps them from failing the gate in the meantime. `AvailabilityCalendar.tsx` (the one component with no other role) was deleted in the 2026-12-30 cleanup; the ui primitives remain as cn-merge corpus fixtures.
- The gate ignores `exports` entirely. That is a deliberate coverage gap: a real unused export will not fail CI, and the cleanup task that removes the dead components should re-enable that check if it wants the signal.
- knip 6 requires Node >= 20; the repository's minimum is 22.13.1, so this is satisfied.
- `depcheck` remains as a second opinion but its output is advisory; the gate is knip.

## Reversibility (cost to undo)

Low. Restoring a removed package is one `npm install` line; nothing in `src/` referenced any of them. Un-ignoring an entry in the knip config is a config edit.

## Follow-ups (tasks/findings created)

- Dead components flagged by knip (`ui/alert.tsx`, `ui/progress.tsx`, `ui/textarea.tsx`, `cloudflare/voice-agent/nova-probe.ts`) and unused exports are logged as findings for a cleanup task. `AvailabilityCalendar.tsx` was deleted 2026-12-30 (see V-DEP-03 update).
- T0.4 CI gains a `deps` job running `npm run deps:check`.
- ADR-0004 remains the source of truth for audit and update policy.
