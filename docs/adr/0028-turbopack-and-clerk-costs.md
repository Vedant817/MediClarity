# ADR-0028: Turbopack production build rejected; Clerk runtime costs measured

- Status: Accepted
- Date: 2026-12-25
- Phase/Task: 100x optimization sprint (post-v1.0.0, session 14 addendum)

## Context

Two largest remaining baselines after the 100x sprint batches: cold
production build (~78–103 s on the dev box) and signed-in script
transfer (509 KB in Lighthouse, of which the app's own First Load JS
is 115 kB). Both were measured for a shipped optimization; Turbopack
was trialled end-to-end and rejected on measurement, while a
348 ms server-render cost hiding in the dashboard page was found,
fixed, and shipped.

## Decisions

1. **Turbopack production build: measured, rejected (2026-12-25).**
   `next build --turbopack` compiles in 12.5 s vs webpack's 31.6 s and
   finishes cold in 42 s vs 78 s on this machine — but First Load JS
   regresses on every route (landing 115→132 kB, dashboard 115→192 kB,
   reports 228→336 kB, shared 103→138 kB) because Turbopack chunking
   deduplicates far less (top chunk 1275 KB vs webpack's 496 KB pdf.js;
   total static JS 6.09 MB vs ~5.5 MB). Under the sprint's
   zero-regression bar that trade is a hard no. Two parity blockers
   were also measured: Turbopack has no `.mjs` asset module type, so
   the pdf.js worker `?url`/asset-rule approach fails
   (`Export default doesn't exist`); a `workerPort` +
   `new Worker(new URL(...))` refactor builds under both bundlers but
   cannot offset the chunking regression. The trial was fully
   reverted (zero diff). Revisit trigger: Turbopack build chunking
   reaches webpack parity on shared-chunk deduplication (re-trial is
   cheap: `npx next build --turbopack` + FLJS table comparison), or
   CI build minutes become the binding constraint.
2. **Implemented 2026-12-25 (same day, directive): ClerkJS removed
   from (app) routes.** Server identity (auth() userId + httpOnly
   profile-snapshot cookie refreshed by POST
   /api/account/profile-snapshot) feeds a SessionIdentity context
   replacing ClerkProvider/useUser/useAuth/useClerk on all signed-in
   pages; sign-out is a server action (Backend-API session revoke +
   cookie deletion). Measured after: signed-in Lighthouse script
   transfer 509.3KB -> 155.9KB (-69%), perf 87-96 -> 100, TBT
   245-538ms -> 53ms, TTFB -> 170ms, LCP 769-969ms -> 768ms, CLS ~0.
   First Load JS also fell on Clerk-consuming routes (chat 147->118kB,
   reports 228->198kB, appointments 196->167kB). Signed-in browser
   verification: dashboard greeting/profile fields from snapshot,
   real sign-out flow ends the session (dashboard redirects to
   /login). ClerkProvider remains only in (auth) layouts.

3. **Signed-in script transfer is ClerkJS-dominated (measured).**
   Resource-timing breakdown on signed-in /dashboard: Clerk CDN
   scripts transfer 212 KB (ui-common 119 KB, vendor 47 KB, framework
   43 KB in one run) of Lighthouse's 509 KB script total; the app's
   own First Load is 115 kB. Removing ClerkJS from signed-in pages
   requires replacing `(app)`-layout ClerkProvider + every
   `useUser`/`useAuth` consumer (~13 client pages) with server-derived
   identity props and a server-action sign-out — the audit's
   MED-HIGH-risk item, now precisely sized. Deferred as its own
   auth-surface refactor (needs signed-in e2e rework: the testing-token
   fixtures drive ClerkJS). Trigger: a signed-in script-transfer
   budget (e.g. LH ratchet <400 KB) or perf-score floor the current
   stack misses.
4. **Dashboard TTFB: `currentUser()` removed from the render path
   (shipped 2026-12-25).** The RSC dashboard called Clerk Backend API
   `currentUser()` (measured median 348 ms, range 339–363 ms over
   REST) in parallel with its DB queries, dominating responseStart
   (393–476 ms observed). First name now comes from the
   `mc_first_name` display cookie set client-side by
   `FirstNameCookie` (identity remains `auth()`-derived server-side;
   the cookie is cosmetic only). Warm responseStart after: 106–114 ms
   (~4× faster); greeting shows the name from the second visit onward
   (first visit falls back to "there" until the cookie is set).
   `currentUser()` remains in the ingest route where the profile name
   is a correctness input (patient-mismatch detection), not cosmetic.
