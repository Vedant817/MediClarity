# ADR-0027: Bundle deferrals — tailwind-merge cn(), Clerk scoping, landing floor

- Status: Accepted
- Date: 2026-12-25
- Phase/Task: 100x optimization sprint (post-v1.0.0)

## Context

The 2026-12-25 100x sprint measured every route's First Load JS and
audited the shared bundle. Three frontend-audit items remained open at
sprint close. Each was measured before deciding; this ADR records why
two are deferred and one is already satisfied, instead of shipping
fragile wins against a zero-regression bar.

## Measurements (2026-12-25, this machine, cold production build)

- Landing First Load JS composition: ~98 kB gz of the 119 kB total is
  React + Next runtime (two chunks); page chunk 4.9 kB gz, root layout
  chunk 3.4 kB gz. Public pages contain **zero Clerk code** (verified
  by chunk grep: no `clerk` hits in any landing-loaded chunk; root
  layout has no ClerkProvider — scoping to `(app)`/`(auth)` layouts
  predates this sprint).
- tailwind-merge (`cn()` in `src/lib/utils.ts`) is isolated in one
  shared chunk (4909: 24.2 kB raw / 7.6 kB gz) loaded by every route.
  A controlled experiment (clsx-only `cn()`, measured, then reverted)
  removes exactly that chunk: every route's First Load JS drops
  7–8 kB (landing 119→112, dashboard 119→111, appointments 200→192,
  chat 151→143, reports 232→225, share 146→138).
- The same experiment was screenshot- and computed-style-verified
  signed-in (dashboard, reports, settings): computed styles were
  identical with and without twMerge on every discriminating surface
  tested (brand-teal Button overrides `rgb(11,118,110)`, Badge
  `px-3 py-1` padding 12px/4px). Correctness under clsx-only rests
  entirely on Tailwind's generated-stylesheet ordering (custom-theme
  colors and larger spacing values happen to sort later), not on
  class order: a future smaller-spacing or differently-ordered color
  override would silently lose. No unit/integration/e2e gate in CI
  runs signed-in computed-style assertions (HA-006), so such a
  regression would ship unnoticed.
- `cn()` has 45 call sites, all inside shadcn ui primitives merging
  variant classes with caller `className` overrides, plus two
  conflict-free sites in Markdown components. A group-aware
  mini-merger would need a corpus test (every ui base × variant ×
  repo override) to be safe, and tailwind-merge 3.2.0 offers no
  tree-shaken subpath (only full bundle / es5); `createTailwindMerge`
  subset configs carry the same completeness risk per-group.

## Decisions

1. **Keep tailwind-merge `cn()` (deferred removal).** The ~7–8 kB gz
   per route is real but small (~6% of landing First Load), and the
   swap's correctness currently depends on stylesheet ordering luck
   rather than semantics. Trigger to revisit: a landing/shared JS
   budget tightening (e.g. `<110 kB` First Load) or a bundle-analyzer
   pass — then implement a group-aware merger with an extracted-corpus
   equality test against twMerge (auto-extended from `src/` class
   literals) plus signed-in computed-style e2e assertions, and
   re-verify with this sprint's probe method.

   **Update 2026-12-25 (same day): trigger met by directive, implemented.**
   `src/lib/cn-merge.ts` is a group-aware merger (modifier-aware parsing,
   oracle-probed conflict relations incl. font-size→leading) proven
   byte-identical to twMerge on the full extracted corpus — every
   class string in `src/**/*.tsx` alone plus every (ui cn/cva base ×
   className override) pair — by `tests/cn-merge-corpus.test.mjs`
   (twMerge kept as devDependency oracle; new unmodelled utilities fail
   the suite). Shipped measurement: chunk 4909 eliminated; First Load
   landing 119→115 kB, dashboard 119→115, appointments 200→196,
   chat 151→147, reports 232→228, share 146→141 (the classifier costs
   ~3 kB gz of the 7–8 kB experiment delta). Signed-in computed styles
   re-verified identical (brand overrides, badge padding) and dashboard
   screenshot unchanged. The clsx-only variant remains rejected for the
   stylesheet-ordering fragility above.

2. **Clerk scoping: already satisfied on public routes; `(app)`
   ClerkProvider stays.** Landing and other public pages ship no
   Clerk JS. Inside `(app)`, every page/sidebar consumes
   `useUser`/`useAuth`, so the layout-level provider is load-bearing;
   per-page scoping was the audit's MED-HIGH-risk item with no
   measured need once public routes are clean. Trigger: a signed-in
   route measured Clerk-bound at the margin (not today: dashboard
   First Load is shared-runtime-bound at 119 kB).
3. **Landing/shared floor accepted.** At 119 kB First Load (103 kB
   shared framework runtime), landing is runtime-bound; the only
   remaining lever was item 1. Landing Lighthouse (mobile, prod
   build, system Chrome) measured 89 / LCP 2507 ms / CLS 0 on
   2026-12-25 vs recorded 93 / 2463 ms / 0 — unchanged within
   variance, no regression from sprint changes.

## Related measurement caveat (harness defect, recorded)

The signed-in Lighthouse bench (`benchmark-lighthouse-signedin.mjs`)
relaunches Chrome in phase 2 and loses the Clerk session cookie
(__session JWT expiry/non-persistence), landing on `/login`. Its
recorded Goal-6 "dashboard" row (93 / LCP 2201 ms) shares the exact
CLS float with two independent login-page runs
(0.002115199727036219) and is therefore login-page metrics, not
dashboard metrics. Valid signed-in dashboard vitals come from
in-page PerformanceObserver probes in a live session (2026-12-25,
prod build, localhost, unthrottled): LCP 624 ms desktop / 448 ms
mobile-390, CLS 0 / 0.0021, zero long tasks — vs the recorded
pre-RSC prod mobile LCP 3084 ms / CLS 0.47 (skeleton swap). Fixing
the bench (persistent-cookie + refresh-before-relaunch, or
single-process LH) is deferred harness work; until then, signed-in
numbers must come from in-page observers and say so.
