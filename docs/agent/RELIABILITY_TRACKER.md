# Reliability & Feature Plan — Execution Tracker

_Source plan: [RELIABILITY_AND_FEATURE_IMPLEMENTATION_PLAN.md](RELIABILITY_AND_FEATURE_IMPLEMENTATION_PLAN.md) (baseline `325fc70`, ancestor of current `main`). This tracker is the persistent status record required by the plan ([§14 reusable task record](RELIABILITY_AND_FEATURE_IMPLEMENTATION_PLAN.md#reusable-task-record)). Update it in the same commit as each change._

**Program branch:** `feat/reliability-plan` (from `main @ 0839c61`, PR #57 merge)
**Safety law:** playbook N1–N11 always; synthetic data only locally; no prod mutations, spend, or external comms (HA-gated).

## Status legend

`OPEN` · `REPRO` (failing test recorded) · `IN-PROGRESS` · `DONE` (evidence linked) · `BLOCKED-HA` (genuine human gate; local work continues)

## Order 0 — Reproductions (plan §1/§2)

| ID  | Status                | Evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| --- | --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| —   | DONE (baseline)       | Focused suites on `main @ 0839c61`: unit 43/43 (`pdf-text-layer, report-date, lab-display, trend-series, trend-units, doctor-packet`), integration 17/17 (`extraction-pipeline, lab-corrections, trends`) — all green, i.e. R01–R08 audit probes are uncovered by existing tests.                                                                                                                                                                                    |
| R01 | OPEN                  | Reproduction pending (grounding row-swap probe, §4.3).                                                                                                                                                                                                                                                                                                                                                                                                               |
| R02 | OPEN                  | Reproduction pending (mixed digital+image-only PDF page coverage, §4.2).                                                                                                                                                                                                                                                                                                                                                                                             |
| R03 | DONE (1A containment) | Reproduced verbatim (`A <5 mg/L, B >12 mg/L` → `A 12 mg/L`). Fixed in `doctor-packet.ts` (letter-led tag strip only; ≤/≥/− mapped to WinAnsi-safe ASCII). Permanent tests + real-PDF round-trip: `tests/reliability-packet.test.mjs` 7/7; stress verifier 6 pages verified. Remaining sub-item: embedded-font glyph fidelity for ≤/≥ (meaning preserved via <=/>= meanwhile).                                                                                        |
| R04 | IN-PROGRESS           | Containment landed: packet defaults to selected report only (account-wide `/api/labs` history fetch removed), detail fetch failure blocks with retry instead of excerpt/upload-date substitution, cover period from report rows + `reportDay` (never upload instant), account-holder name no longer used as patient proxy. Tests in `tests/reliability-packet.test.mjs`. Remaining: inclusion-screen UI for explicit extra scope; mobile visit-summary parity check. |
| R05 | OPEN                  | Reproduction pending (fasting/post-meal glucose series split web vs packet, §4.3).                                                                                                                                                                                                                                                                                                                                                                                   |
| R06 | OPEN                  | Reproduction pending (0.001→0.004 delta renders 0, §4.3).                                                                                                                                                                                                                                                                                                                                                                                                            |
| R07 | OPEN                  | Reproduction pending (`2026-02-30` rollover, ambiguous dates, TZ day shift, §4.3).                                                                                                                                                                                                                                                                                                                                                                                   |
| R08 | OPEN                  | Containment pending (subject confirmation before personal aggregation, §4.1).                                                                                                                                                                                                                                                                                                                                                                                        |

## Stage 1 — Trustworthy results (plan §4)

| ID                                   | Status | Next action                                                                                                      |
| ------------------------------------ | ------ | ---------------------------------------------------------------------------------------------------------------- |
| R01 grounding+verdict storage        | OPEN   | Row/column/page-bound grounding; carry per-field verdicts to storage/DTOs; unresolved excluded from derived use. |
| R02 page inspection+assembly         | OPEN   | Per-page disposition manifest; no silent truncation (DOC01).                                                     |
| U06 failure classes                  | OPEN   | Typed extraction outcomes replacing catch-all empty array.                                                       |
| U05 progress+exit                    | OPEN   | Stage-separated progress with page counts/reasons; depends B01–B04.                                              |
| R06 printed vs computed forms        | OPEN   | Central display-value contract (precision, small deltas).                                                        |
| R07 date provenance                  | OPEN   | Strict calendar validation; collection/issue/upload separation; Asia/Kolkata display zone.                       |
| R05 comparison rules                 | OPEN   | Shared series builder verdicts (comparable/separate/insufficient).                                               |
| Range policy                         | OPEN   | Preserve printed interval text/bands/flags; no borrowed intervals.                                               |
| C01 warning recompute on save        | OPEN   | Server-selected warnings recomputed; client projection replaced/refetched.                                       |
| C02 artifact revision tagging        | OPEN   | Summaries/caches/packets tagged with input revisions; stale labelled.                                            |
| C03 operation key + expected version | OPEN   | Idempotent correction writes; replay-safe.                                                                       |
| C04 evidence-backed review workflow  | OPEN   | Separate from numeric PATCH; reversible correction history.                                                      |
| C05 unresolved-review grouping       | OPEN   | Per-report/page review queue with source evidence.                                                               |
| F06 report quality/completeness      | OPEN   | Manifest-derived counts on list/detail/packet/AI contexts.                                                       |
| Medication containment (§4.4)        | OPEN   | Extracted mentions staged unconfirmed; excluded from interaction scans.                                          |

**Stage 1 exit gate:** R01–R08 regression-covered, C01–C05 pass, PDF scope+text round-trip, partial data visibly qualified.

## Stage 2 — Reliable existing workflows (plan §5)

| Group                       | IDs                                              | Status                    |
| --------------------------- | ------------------------------------------------ | ------------------------- |
| Capture/upload              | U01, U02, U03, U04, U07, U08, U09, U10, U11, U12 | OPEN (U05/U06 in Stage 1) |
| History/trends              | T01–T10                                          | OPEN                      |
| Chat/voice/camera           | AI01–AI06, V01–V04                               | OPEN                      |
| Meds/reminders/appointments | M01–M03, N01–N04                                 | OPEN                      |
| Sharing/privacy             | S01–S03, D01–D05                                 | OPEN                      |

## Stage 3 — Returning users & doctor visits (plan §6)

F02 comparison · F04 universal search · F03 visit preparation · F05 timeline · F07 glossary · F10 tasks · F11 language/a11y — all OPEN, each behind default-off flag + value test (plan §6). Dependencies: Stage 1 evidence contract, Stage 2 access controls.

## Stage 4 — Family Health Vault (plan §7)

F01 + sequence steps 1–7 — OPEN. Gated on Stage 1 subject separation (R08), audited permissions, consent decisions, erasure coverage; negative isolation matrix must pass before enabling additional profiles. Consent/authority policy decisions may need HA-007/HA-008/HA-021 input (record decisions; continue with tests/fixtures meanwhile).

## Stage 5 — Documents, interop, anatomy (plan §8)

| Group              | IDs                                              | Status                                                                  |
| ------------------ | ------------------------------------------------ | ----------------------------------------------------------------------- |
| Document organizer | F08 (8 types, ordered)                           | OPEN                                                                    |
| Interop            | F12 (FHIR local, import, ABDM, clinician collab) | OPEN; ABDM live = BLOCKED-HA (HA-019)                                   |
| Emergency card     | F09                                              | OPEN (default-off; ADR + clinical/privacy review required)              |
| Anatomy            | A01–A06                                          | OPEN; asset redistribution/clinical review = BLOCKED-HA (HA-023/HA-024) |

## Cross-cutting registers

| Area      | IDs                                     | Status                                                                  |
| --------- | --------------------------------------- | ----------------------------------------------------------------------- |
| Android   | AND01–AND14 (§9)                        | OPEN                                                                    |
| Billing   | PAY01–PAY13 (§10)                       | OPEN; live INR = BLOCKED-HA (HA-010); Stripe test-mode fixtures allowed |
| Backend   | B01–B15 (§11)                           | OPEN; start each with earliest dependent feature                        |
| Scenarios | DOC01–DOC04, LAB01–LAB04, J01–J15 (§12) | OPEN — build into integration/e2e suites per journey                    |
| Scorecard | §12.3 zero-tolerance invariants         | Targets (not claims); record measured counts per release corpus         |

## Human-gated blockers (continue around them)

HA-003/004/005 credential revocations · HA-007 clinical table sign-off · HA-008 regulatory review · HA-009 reminder email domain · HA-010 Razorpay/INR/GST · HA-011 audit WORM role · HA-012 prod S3 · HA-014 HF token · HA-015 prod encryption/retention · HA-016 VLM/GPU budget · HA-017 real-report eval approval · HA-018 Cloudinary prod migration · HA-019 ABDM sandbox · HA-020 Turnstile · HA-021 DPDP/HIPAA counsel · HA-022 external launch · HA-023/024 anatomy rights/clinical review. Detail: [HUMAN_ACTIONS.md](HUMAN_ACTIONS.md).

## Decision log (this program)

- 2026-12-31 · R03 containment chose letter-led HTML tag stripping + ASCII comparator mapping over embedded-font rendering (reversible, WinAnsi-safe; glyph fidelity tracked as R03 remainder). R04 containment chose report-only packet default over account-wide history (inclusion screen is the explicit-scope follow-up). Both recorded here + F-SU-112.
