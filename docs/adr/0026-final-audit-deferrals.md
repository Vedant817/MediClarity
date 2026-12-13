# ADR-0026: Final-audit deferrals — Hindi scope, unmet targets, critic substitution

- Status: Accepted
- Date: 2026-12-13
- Phase/Task: Goal 7/7 (Final Definition of Done & Release Audit)

## Context

The Goal 7/7 §4 bar requires every FEATURES.md feature to beat its
baseline _and target_, full Hindi locale polish, and a System-Design
Critic on Grok 4.7 xhigh. Three items cannot honestly meet that bar at
v1.0.0. Per the §4 escape hatch ("except items formally deferred by
ADR with a real external reason"), each is deferred here with its
reason and revisit trigger rather than claimed as passed.

## Decisions

1. **Hindi locale is landing + sample only (deferred full UI).**
   Shipped: Hindi dictionary + toggle for the landing hero and sample
   report headings (`src/lib/i18n-hi.ts`, `HeroCopy`, `SampleTable`),
   with the medical disclaimer translated. The authenticated app UI
   (dashboard, reports, settings, chat) remains English because there
   is no UI i18n framework in the codebase — string extraction across
   ~60 surfaces is its own project. Trigger: adopt a dictionary-based
   i18n layer (next-intl or equivalent) when the first authenticated
   Hindi cohort is on the roadmap; until then the toggle is scoped to
   public pages and says so by construction (no fake coverage).

2. **Unmet measured targets are accepted known limitations, with
   external reasons (full detail in docs/eval/RESULTS.md):**
   - OCR scanned-photo recall (0.7125 vs ≥0.96 target; photos ≥0.93):
     no measured CPU engine reaches the targets on the frozen set.
     Path/trigger: VLM escalation default (ADR-0018) once a hosted
     VLM budget exists, or a GPU runner for heavier engines.
   - Mobile web performance (93 vs ≥95; LCP 2201 ms vs <2000 ms):
     measured on localhost production builds; production CDN/edge
     caching is deployment configuration (HA-012-era deploys), and
     field INP needs real devices (F-SU-18). Trigger: production
     deployment measurement with CrUX-style field data.
   - Hindi speech recognition (WER 0.3048 vs English 0.0512):
     en_in/Svarah datasets are credential-gated (HA-014). Trigger:
     HF token supplied; re-measure and re-tune.
   - Readability (15/20 surfaces > Grade 8): mandated disclaimer
     wording is ratcheted per-surface; further simplification needs
     clinical-legal review of the mandated text itself (HA-008).

3. **System-Design critic substitution recorded.** The requested
   Grok 4.7 xhigh critic route (Cline ACP `x-ai/grok-4.7`) failed
   THREE times with internal errors (twice during the final audit at
   `8a962b7`, once on retry at the v1.0.0 tag `f8e9818`) and was not
   retried further per retry discipline. The delta re-check instead
   ran on OpenCode `xai/grok-4.6` with variant `xhigh`, returning
   PASS-WITH-MINORS with 0 critical/high. Grok 4.6-xhigh therefore
   stands as the System-Design critic of record for this release —
   a tooling limitation (provider-side internal errors), not a
   skipped audit. Re-running 4.7 remains possible whenever the route
   recovers; no code depends on the critic's identity.

## Consequences

- v1.0.0 ships with these limitations explicitly documented in
  RESULTS.md, the public /accuracy page, and the Privacy page where
  user-facing.
- None of the deferrals blocks the paid/free product paths that were
  verified (upload → extract → trends → share, DPDP rights, Lab API).
- Each deferral has a named trigger tied to an external input
  (credentials, deployment measurement, legal review, or an i18n
  framework adoption) rather than an open-ended "later".
