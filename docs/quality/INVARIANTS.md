# Invariant catalog

_Last updated: 2026-12-10. Every invariant the code relies on, where it is
enforced, and what evidence exists._

Evidence levels, strongest first:

- **exhaustive**: every case in a finite domain is enumerated in a test. This
  is a bounded proof, not a general one.
- **property**: fast-check generates inputs; no counterexample found. Strong
  evidence, not a proof.
- **unit**: specific cases. It pins behaviour but does not quantify.
- **meta**: a repository-wide static check (grep/AST), which covers all code.
- **gap**: no test yet, or blocked on Clerk credentials (HA-006).

A strict formal proof (TLA+/Alloy/Lean) is not set up in this repository; the
honest maximum today is bounded exhaustive enumeration plus property testing,
and each row says which it has.

| #   | Invariant                                                                               | Origin                           | Enforced by                            | Evidence                                                                     | Level                 |
| --- | --------------------------------------------------------------------------------------- | -------------------------------- | -------------------------------------- | ---------------------------------------------------------------------------- | --------------------- |
| 1   | No planted PII survives redaction                                                       | fix(telemetry) rounds 1-4        | `src/lib/redact.ts`                    | `tests/redact.test.mjs` fuzz property                                        | property              |
| 2   | An audit chain detects any modified, deleted-middle or reordered event at the exact seq | T2.14                            | `src/lib/audit-chain.ts`               | `tests/property-audit-chain.test.mjs` (chains 1-3 exhaustive, longer random) | exhaustive + property |
| 3   | A truncated chain tail is detected against the recorded head                            | found by the property test above | `ChainExpectation` in `audit-chain.ts` | same file, truncation property                                               | property              |
| 4   | The disclaimer appears exactly once, whatever the model wrote                           | fix(summary) 22db27f             | `ensureDisclaimer`                     | `tests/property-disclaimer.test.mjs`                                         | property              |
| 5   | Unit conversion round-trips                                                             | fix(units) 838c2e5               | `analyte-table.ts` conversions         | `tests/ucum.test.mjs`                                                        | property              |
| 6   | A printed name maps to at most one analyte, and never mints a code                      | T4.1                             | `mapPrintedName`                       | `tests/analyte-mapper.test.mjs`                                              | property              |
| 7   | A critical value never gets reassurance, and names 112                                  | fix(P4) c7b7461                  | `critical-values.ts`                   | `tests/critical-values.test.mjs`                                             | unit                  |
| 8   | Every single-symptom red flag escalates on its own                                      | fix(triage) 95b30f3              | `triage.ts`                            | `tests/triage.test.mjs`                                                      | unit                  |
| 9   | Hindi/Hinglish condition and emergency text is read                                     | fix(safety) 0335408              | `chat-safety.ts`, `triage.ts`          | `tests/chat-safety.test.mjs`, `tests/triage.test.mjs`                        | unit                  |
| 10  | A range is never invented, and `not_provided` never shows stray bounds                  | fix(P4) dca9012                  | `range-display.ts`, `labs.ts`          | `tests/range-display.test.mjs`, `tests/trend-series.test.mjs`                | unit                  |
| 11  | An extracted flag is never accepted without a printed range                             | fix(labs) 72b88ff                | `labs.ts`                              | `tests/labs.test.mjs`                                                        | unit                  |
| 12  | A summary with a diagnostic claim, reassurance or an unsupported number is rejected     | T4.7                             | `summary-guard.ts`                     | `tests/summary-guard.test.mjs`                                               | unit                  |
| 13  | The share payload never contains owner ids or the document URL                          | fix(P4) 5bb1832                  | share query projection                 | `tests/critical-banner.test.mjs`                                             | unit                  |
| 14  | A late webhook never downgrades a paying user                                           | T2.13                            | `subscription-sync.ts` monotonic guard | `tests/integration/webhook-idempotency.test.mjs`                             | unit (DB)             |
| 15  | A duplicate webhook applies once                                                        | T2.13                            | `webhook-events.ts` unique claim       | same file                                                                    | unit (DB)             |
| 16  | Credit balance never goes negative and never double-spends                              | T6.8                             | `credits.ts` atomic update             | `tests/integration/credits.test.mjs` (20 concurrent spends)                  | unit (DB)             |
| 17  | One trend series never mixes tests or units                                             | T6.3                             | `trend-series.ts` series key           | `tests/trend-series.test.mjs`                                                | unit                  |
| 18  | Report context is bounded                                                               | T4.x                             | `records-context.ts`                   | `tests/records-context.test.mjs`                                             | unit                  |
| 19  | No route trusts a client-supplied userId                                                | N6                               | every route uses `auth()`              | `tests/identity-safety.test.mjs`                                             | meta                  |
| 20  | No request-derived userId reaches a model call without a session                        | N6                               | routes + llm layer                     | `tests/identity-safety.test.mjs`                                             | meta                  |
| 21  | The doctor packet carries the disclaimer on every page and loses no row                 | fix(packet) b3242e1              | `doctor-packet.ts`                     | `scripts/verify-doctor-packet*.mjs` (real PDF text extraction)               | unit                  |
| 22  | Production refuses to boot with unsafe configuration                                    | fix(boot-gate) 0bcfe38           | `env.ts` boot gate                     | `tests/env.test.mjs` incl. a fresh process                                   | unit                  |
| 23  | Git hooks fail closed                                                                   | fix(hooks) rounds                | `.husky`, `git-hooks.mjs`              | `tests/git-hooks.test.mjs`, `hooks-doctor`                                   | unit                  |
| 24  | The voice path's deterministic safety layer holds                                       | fix(voice) f2ef657               | worker safety layer                    | `cloudflare/voice-agent` tests                                               | unit                  |
| 25  | The scheduler never claims a booking without a payload                                  | fix(scheduler) c51e087           | `scheduler-context.ts`                 | `tests/scheduler-context.test.mjs`                                           | unit                  |
| 26  | The e2e auth bypass stays absent                                                        | fix(T0.9) 6d60b95                | removed, not hardened                  | `tests/e2e/bypass-safety.test.mjs`                                           | unit                  |
| 27  | A 3D model scale never vanishes on bad input                                            | fix(3d) c2086c1                  | `stableModelScale`                     | `tests/anatomy-*.test.mjs`                                                   | property              |

## Known gaps

- The UI fixes (3D framing, dialog layout, sticky footers, theme locking,
  responsive keyboard access) have no automated regression test: their proof is
  the browser e2e, which is blocked on Clerk credentials (HA-006).
- Rows 14 and 16 are example-based DB tests; the ordering and credit
  invariants deserve generated-sequence property tests (next).
- Row 13 is pinned by one test, not a property over arbitrary reports.
