# Metrics spec (T12.9) — definitions tied to `src/lib/analytics.ts`

_Status: measurement contract for GTM/fundraising reporting. Event names/properties are **measured** from `EVENT_SPECS` in `src/lib/analytics.ts`; funnel wording follows `docs/analytics/FUNNELS.md`. Targets marked **assumption** are planning targets, never results. Where emission is missing, the metric is labelled UNMEASURED/partial — never backfilled with invented numbers._

## 1. Event vocabulary (source of truth: `EVENT_SPECS`)

Person ids are HMAC pseudonyms; no person properties are set; properties outside the spec are dropped before transport. Analyte names/values/ranges must never become properties. Consent-withdrawn users emit nothing (undercount is by design).

| Event                                | Allowed properties                                                                             | Emission status*                                                                             |
| ------------------------------------ | ---------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `signup_completed`                   | —                                                                                              | Allowlisted, no emission call site found (Suite 10)                                          |
| `onboarding_goal_selected`           | `goal`: understand_one / track_condition / family_member                                       | Emitted (onboarding route)                                                                   |
| `sample_report_viewed`               | —                                                                                              | Emitted (sample pages)                                                                       |
| `report_upload_started`              | `modality`: pdf / image                                                                        | Allowlisted, no emission call site found (Suite 10)                                          |
| `report_processed`                   | `success` (required), `modality`, `pages`, `durationBucket` (under_10s/10_30s/30_60s/over_60s) | Emitted (ingest route)                                                                       |
| `report_failed`                      | `errorClass` (required, closed enum)                                                           | Emitted (ingest route)                                                                       |
| `results_viewed`                     | `surface`: dashboard / share / packet                                                          | Allowlisted, no emission call site found (Suite 10)                                          |
| `trend_viewed`                       | `series`                                                                                       | Allowlisted; no emission call site found in `src/` grep 2026-12-26 — verify before reporting |
| `share_created`                      | —                                                                                              | Allowlisted; no emission call site found — verify                                            |
| `packet_downloaded`                  | —                                                                                              | Allowlisted; no emission call site found — verify                                            |
| `paywall_shown`                      | `feature` (required): trends/share/packet/api/voice/chat                                       | Emitted (trends, share observed; other features allowlisted)                                 |
| `checkout_started`                   | `plan`: pro / lab                                                                              | Emitted (checkout route)                                                                     |
| `subscription_started`               | `plan`: pro / lab                                                                              | Allowlisted, no emission call site found (Suite 10)                                          |
| `subscription_canceled`              | `plan`: pro / lab                                                                              | Allowlisted; no emission call site found — verify                                            |
| `reminder_sent` / `reminder_clicked` | `kind`: retest                                                                                 | Allowlisted; no emission call site found — verify                                            |
| `api_key_created`                    | —                                                                                              | Allowlisted (analytics); audit action also exists — verify analytics emission                |
| `api_report_processed`               | `pages`, `durationBucket`                                                                      | Allowlisted; no emission call site found — verify                                            |

\*Emission column verified by `src/` grep + `docs/performance/BENCHMARKS.md` Suite 10 (funnel audit) on 2026-12-26. "Allowlisted" means the spec permits the event; it does **not** mean data exists. Re-grep before each investor update.

## 2. Metric definitions & formulas

### Activation & time-to-first-value

Definition (**measured**, `docs/analytics/FUNNELS.md`): new user uploads and views results within 24 h of signup.

- Steps: `signup_completed` → `report_upload_started` → `report_processed{success=true}` → `results_viewed` (≤24 h).
- `Activation % = distinct activated / distinct signup_completed`.
- Report step-to-step conversion + median `results_viewed.ts − signup_completed.ts`.
- Status: **UNMEASURED via events until emission lands** (3 of 4 steps allowlist-only). Interim proxy (labelled proxy, never "activation"): `distinct(report_processed success in first 24h) / signups (account DB)`. Synthetic bench TTFV 13.4 s (hosted staging path) is not this metric (**measured**, `src/lib/accuracy-data.ts`).

### Upload reliability

- `Upload success rate = count(report_processed, success=true) / (count(success=true) + count(report_failed))`, overall + by `modality` + by `errorClass`.
- Operational rate feeding `docs/ops/SLO.md` SLI 1 (target 99.0%; target ≠ result).

### Free → Pro (and → Lab) conversion

- Funnel: `paywall_shown` (dedup person+day; fires per render) → `checkout_started{plan}` → `subscription_started{plan}`.
- `Paywall→checkout % (feature, plan)`, `Checkout→paid % (plan)`, `Paywall→paid %`.
- Finance truth for paid counts is the billing ledger (Stripe/Razorpay), not events, while `subscription_started` emission is pending.

### Week-4 retention (W4)

Definition (**measured**, `docs/analytics/FUNNELS.md`): signup-cohort user retained in week 4 iff `report_processed(success)` or `trend_viewed` occurs on days 22–28, counted once per person per week.

- `W4 retention % = retained distinct / cohort signups`. Report W1–W4 by signup week.
- Status: **partial** until `trend_viewed` emission is verified; report the `report_processed`-only variant explicitly labelled partial.

### COGS per report & gross margin

- `COGS/report = (OCR spend + LLM compute + storage + bandwidth + per-report support tooling) / reports processed (consumer + Lab API)`. Sources: vendor invoices / self-hosted run metering; denominator from `report_processed` + `api_report_processed` (or billing meter `lab_report_processed`). SLO cost SLI is not yet emitted (**measured**, `docs/ops/SLO.md` §5) — compute offline, label source month.
- `Gross margin (plan) = (plan revenue − variable COGS − payment fees) / plan revenue`. Prices **measured** (`src/config/product.ts`); COGS/fees **assumption** until invoiced (`docs/company/model-inputs.json`). Worked margins: `docs/company/financial-model.md`.

### Lab API usage / latency / errors

- Adoption (**measured**, `docs/analytics/FUNNELS.md`): `api_key_created` → `api_report_processed`; repeat within 7 days = active integration.
- Usage: reports/tenant/day vs limits — 10 req/min, default monthly quota 2,000, max 5 keys/account (**measured**, `API_LIMITS` in `src/config/product.ts`). Usage revenue = reports × $0.05 (USD config, **measured**).
- Latency: p95 of `POST /api/v1/structure` per `docs/ops/SLO.md` SLI 4 (target ≤5 s; target ≠ result). Analytics only buckets duration (`durationBucket`); precise p95 comes from server histograms.
- Errors: HTTP 401 (bad key) / 429 (rate) / 5xx rates from server metrics; analytics has no Lab-error event — do not infer from `report_failed`.

### MRR / ARR

- `MRR = Σ monthly-equivalent active subscriptions` (annual plans ÷ 12). `ARR = MRR × 12`.
- Source of truth: billing provider records (Stripe; Razorpay once live). Events are funnel signals only.

### Refunds & churn

- `Logo churn % (plan, month) = subscriptions canceled in month / active at month start`.
- `MRR churn % = MRR lost to cancels/downgrades / MRR at month start` (state gross vs net explicitly).
- `Refund rate $ = refunded $ / collected $` (same period, provider reports).
- Status: `subscription_canceled` emission unverified — compute from billing ledger until event emission is confirmed; never report event counts as churn without the check in §1.

## 3. Reporting rules

1. Every externally reported number states: definition (this file), period, source (events vs billing ledger vs offline COGS), and emission caveats.
2. Targets (SLOs, model scenarios, pilot goals) are labelled **assumption/target**, never merged into actuals tables.
3. Small-n honesty: while cohorts are tiny, report counts alongside percentages.
4. No PHI-adjacent cuts (no analyte/value/condition breakdowns) — the allowlist forbids them by construction.
