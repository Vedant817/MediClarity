# ADR-0029: Critical-CSS inlining deferred; dead dark CSS removed

- Status: Accepted
- Date: 2026-12-25
- Phase/Task: 100x optimization sprint (post-v1.0.0, session 14 addendum)

## Context

Landing Lighthouse (mobile, prod build) sits at perf 94 / LCP
~2476 ms / CLS 0. The render-blocking insight flags the single
14.6 KB gz global stylesheet at 165 ms wasted (simulated Slow-4G).
This ADR records the measurement-driven decision on inlining
critical CSS for the hero, and the smaller stylesheet reduction
shipped instead.

## Measurement (2026-12-25, this machine)

- Stylesheet composition (built CSS, 75 KB raw / 14.6 KB gz before):
  utilities 61 KB raw, at-rules ~13 KB (@supports/@property/@media/
  @font-face/keyframes), base/root 3 KB, dark-mode rules 3 KB raw
  (19 rules, 0.58 KB gz) from 11 `dark:` class usages in ui
  primitives plus a 33-line `.dark` variable block — all dead,
  because the app is forced-light (no toggle exists; nothing sets
  the `.dark` class since next-themes was removed).
- LCP breakdown (LH 13 insight): simulated TTFB 559–937 ms across
  identical runs (variance ±370 ms from Slow-4G simulation on
  localhost), elementRenderDelay ~171 ms, render-blocking CSS
  wastedMs 165 ms. The insight's own estimate of the total prize
  (~165 ms, 6.7% of LCP) is smaller than run-to-run harness noise.
- tw-animate-css keyframes are genuinely used (dialog/select
  enter/exit animations) — not removable.

## Decisions

1. **Critical-CSS inlining: deferred.** Inlining a hand-maintained
   hero subset + async-loading the remainder would save at most the
   ~165 ms insight estimate in simulation — inside harness noise —
   while adding FOUC/CLS risk on the highest-traffic surface and a
   permanent sync burden (every hero class change must re-verify
   the subset; no build tooling currently extracts it). The
   stylesheet is also served with immutable caching in production
   deployments, so repeat visits pay nothing; only first-visit
   throttled mobile pays the chain, and there the dominant term is
   network RTT serialization (deployment topology, HA-012), not
   the 14 KB file. Revisit triggers: (a) field LCP data (CrUX/RUM)
   showing Slow-4G first-visit LCP as a top-quartile problem,
   (b) Next/Tailwind shipping supported critical-CSS extraction,
   (c) a production Lighthouse budget ratchet that this stylesheet
   measurably breaks.
2. **Dead dark CSS removed (shipped).** All `dark:` class tokens
   stripped from ui primitives and the `.dark` variable block
   deleted from globals.css (recoverable from git history).
   Stylesheet: 75 KB/14.6 KB gz → 72 KB/14.15 KB gz, zero `.dark`
   occurrences. Landing Lighthouse after: 94 / LCP 2460–2492 ms /
   CLS 0 (baseline 94 / 2476 ms / 0) — no regression, CLS guard
   held. Forced-light rendering is byte-identical (screenshots +
   computed styles verified in the next-themes removal turn).
