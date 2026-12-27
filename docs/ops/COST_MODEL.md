# Cost model (P9 T9.9)

**Status:** scaffold with labeled inputs. Owner: Vedant Mahajan (solo founder).
Machine-readable twin: `docs/company/cost-model.csv` (one row per input).
This document feeds the financial model in `docs/company/model-inputs.json`;
it does not replace it. Read both together.

## Honesty rules (N9 — read first)

- **No vendor price in this document or the CSV has been verified yet.**
  Every vendor-price row is `sourced` with an empty value and a
  `TBD — verify vendor page` marker. A price may only be entered after a
  human captures the vendor page (URL + access date + the exact figure).
  Never enter a price from memory, a blog post, or another model's output.
- **No GPU/OCR throughput has been measured yet.** `docs/ops/SLO.md` §5
  states this explicitly. Throughput rows are `measured` with an empty
  value and point at that statement; they become real numbers only via the
  T9.1 load tests on the staging GPU stack.
- Every input row carries one of three labels:
  - `measured` — taken from a named file in this repo (path in `source_ref`).
  - `sourced` — a vendor figure captured from its page (URL + date in
    `source_ref`), or `TBD — verify vendor page` while uncaptured.
  - `assumption` — an explicit modeling choice, labeled as such.
- Plan prices below are **revenue** inputs measured from
  `src/config/product.ts` (via `docs/company/model-inputs.json`), not costs.
  INR values in `product.ts` are proposed experiment config, not charges.

## Alignment with `docs/company/model-inputs.json`

`model-inputs.json` is the existing source of truth for the financial
model. Its own note says: prices are measured from `src/config/product.ts`;
**every other field is an explicit assumption**. This cost model preserves
that split exactly:

| Input                                                   | Label        | Source                                                         |
| ------------------------------------------------------- | ------------ | -------------------------------------------------------------- |
| Pro $19/mo, Lab $99/mo, Lab usage $0.05/report, pack $5 | `measured`   | `src/config/product.ts` (via `model-inputs.json` prices)       |
| Free cap 3 reports/month                                | `measured`   | `src/config/product.ts`                                        |
| Payment fee 2.9% + $0.30                                | `assumption` | `model-inputs.json` `assumptions` (verify before external use) |
| COGS/report $0.20 / $0.08 / $0.03 (low/base/high)       | `assumption` | `model-inputs.json` `scenarios.*.cogsPerReportUsd`             |
| Fixed infra $500 / $250 / $120 per month                | `assumption` | `model-inputs.json` `scenarios.*.fixedInfraUsdPerMonth`        |

The scenario COGS figures are **inputs to** `financial-model.csv`, not
outputs of this cost model. Until the bottom-up rows below are filled,
quote them only as scenario assumptions — never as measured unit costs.
When a bottom-up COGS/report is eventually measured, the scenario values
should be reconciled against it in `model-inputs.json` (Orchestrator-owned
file) rather than silently diverging.

## Bottom-up formula (per report)

```
COGS/report = GPU cost
            + OCR cost
            + storage amortised per report
            + egress amortised per report
            + messaging (email/WhatsApp) per report
            + payment fees on the associated charge
```

With every price/throughput input still `TBD`, the formula stays symbolic:

- GPU cost/report `= H / (T × u)` where `H` = GPU hourly price
  (`sourced`, TBD), `T` = measured throughput in pages/hour at 100%
  utilisation (`measured`, TBD), `u` = achieved utilisation (0.20–0.80),
  times pages/report once `pages_per_report` is measured.
- OCR cost/report: vendor path `= pages × vendor price/page`
  (`sourced`, TBD); self-hosted path mirrors the GPU formula with the
  OCR node's own hourly price and measured throughput.
- Storage/egress: `= GB stored × USD/GB-month` and `GB transferred ×
USD/GB` (both `sourced`, TBD), amortised over the reports that produced
  the bytes. India-region pricing only — the residency cell for PHI
  stores is enforced by `src/server/scale/residency.ts`.
- Messaging: `= messages/report × USD/message` (`sourced`, TBD).
- Payment fees on a charge `= fee_pct × charge + fee_fixed`. The CSV
  carries the `model-inputs.json` assumption row (2.9% + $0.30, labeled
  `assumption`) and a separate empty Razorpay row (`sourced`, TBD) —
  never reuse one processor's assumption for the other.

Rate-limit policy factors in `src/server/scale/admission.ts`
(image page = 2, text page = 0.5, premium tier ×2) are relative
accounting weights for admission control. They are labeled `measured`
in the CSV only in the sense that they are read from that file; they are
**not prices** and must never be converted into currency in this model.

## GPU utilisation sensitivity (20%–80%)

If throughput scales linearly with utilisation, cost/report is inversely
proportional to utilisation: `cost(u) / cost(50%) = 0.50 / u`. This is an
arithmetic identity under a stated assumption — it asserts no price and
no throughput:

| GPU utilisation | Cost index vs 50% | Reading                                                                     |
| --------------- | ----------------- | --------------------------------------------------------------------------- |
| 20%             | 2.50×             | idle-heavy node; batch to fill it or shrink it                              |
| 35%             | 1.43×             |                                                                             |
| 50%             | 1.00×             | reference point                                                             |
| 65%             | 0.77×             |                                                                             |
| 80%             | 0.63×             | ceiling for latency headroom; do not plan past this without queue-wait data |

Use: once `H` and `T` are real, read absolute GPU COGS/report off any row
as `index × (H / (T × 0.50))`. Until then this table is the whole honest
answer — a sensitivity shape, not a number of dollars. If measured
throughput turns out non-linear in utilisation (batching effects are
likely), replace these indices with measured points and keep the old rows
out of the CSV.

## How a row earns its label

1. `assumption` → stays until replaced. Record who chose it and when in
   the CSV `notes`.
2. → `sourced`: capture the vendor pricing page (URL, access date, exact
   figure, region/plan name) into `source_ref`. Region must match the
   residency cell (`IN` endpoints only for PHI paths). Re-verify on each
   release; vendors reprice without notice.
3. → `measured`: run the measurement (T9.1 k6 scenarios against the
   compose/GPU stack), store the raw artifact under `docs/ops/capacity/`,
   and cite that path. Localhost numbers must say so (see SLO.md §7 for
   the honesty pattern).

## Review cadence

- Re-check every `sourced` row at each release tag; delete values whose
  vendor page changed scope or region.
- Reconcile scenario COGS in `model-inputs.json` against this model once
  any bottom-up component is measured; a divergence >2× between the
  bottom-up figure and the base scenario is a finding, not a rounding diff.
- Website/YC materials must not quote COGS, margins, or throughput from
  this document beyond what is labeled `measured`/`sourced` here (N9).
