# Financial model (T12.6) — assumptions explicit, CSV generated

_Status: planning model, not a forecast of record. Regenerate with `node --experimental-strip-types scripts/company/build-financial-model.ts` (writes `docs/company/financial-model.csv`, prints margins + month-24 summary)._
_Generated values below are the script's output for the committed inputs — **model output driven by assumptions**, except prices which are **measured**._

## Why JSON inputs (not YAML parsing in code)

`docs/company/model-inputs.json` is the machine input because Node's built-in `JSON.parse` needs **zero new dependencies** and runs under plain `node --experimental-strip-types`. `docs/company/model-inputs.yaml` is a human-readable mirror of the same values — keep them in sync (edit JSON, re-mirror YAML, rerun script). No YAML parser was added to the repo.

## Inputs: measured vs assumption

| Input                                           | Value                                              | Label / source                                                                                                            |
| ----------------------------------------------- | -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| Free allowance                                  | 3 reports/mo                                       | **measured** (`src/config/product.ts`)                                                                                    |
| Pro                                             | $19/mo, $190/yr                                    | **measured** config (USD live Stripe set per file header)                                                                 |
| Lab API                                         | $99/mo, $990/yr + $0.05/report                     | **measured** config                                                                                                       |
| Credit pack                                     | 10 reports / $5 ($0.50/report)                     | **measured** config (`CREDIT_PACKS`)                                                                                      |
| INR prices                                      | ₹1,499/mo Pro; ₹7,999/mo Lab; ₹4/report; ₹400 pack | **measured as proposed config only** — file header: human sets final INR prices/Razorpay IDs (`[HA]`). Model is USD-only. |
| Lab API limits                                  | 10 req/min; 2,000/mo default quota; 5 keys/account | **measured** (`API_LIMITS`)                                                                                               |
| COGS/report                                     | Low $0.20 / Base $0.08 / High $0.03                | **assumption — TBD — verify** (OCR + LLM + storage/bandwidth; replace with vendor quotes + self-hosted run costs)         |
| Payment fees                                    | 2.9% + $0.30/txn                                   | **assumption — TBD — verify** (replace with contracted Stripe/Razorpay rates)                                             |
| Free volume/retention                           | 1.5 reports/user/mo avg; 80% monthly retention     | **assumption — TBD — verify** (replace with analytics)                                                                    |
| Growth / conversion / churn / CAC / fixed infra | Per-scenario table in `model-inputs.json`          | **assumption — TBD — verify**                                                                                             |

Scenario framing: Low = pessimistic outcome (high COGS/CAC/churn, low volume), Base = central, High = optimistic. Fractional tenants/users in the CSV are expected values, not headcounts.

## Formulas (per month, per scenario)

- `signups(t) = signups(t-1) × (1+g)`; `signups(1)` from inputs.
- `pro(t) = pro(t-1)(1−churnPro) + signups(t) × convPro`; `lab(t) = lab(t-1)(1−churnLab) + newLab`.
- `free(t) = free(t-1) × 0.80 + (signups(t) − newPro)` (free retention is the shared assumption).
- Reports: free × 1.5 + pro × reportsPro + lab × reportsLab.
- Revenue: `pro × $19 + lab × ($99 + reportsLab × $0.05)` (monthly billing only; annual billing changes cash timing, not annualised revenue).
- `COGS = reports × cogsPerReport`; `fees = revenue × 2.9% + (pro+lab) × $0.30`.
- `Gross profit = revenue − COGS − fees`; `Contribution = gross − fixedInfra − (newPro×CACpro + newLab×CACLab)`.
- `MRR = revenue` (monthly-equivalent), `ARR = MRR × 12`, `grossMargin% = gross/revenue`.

## Per-plan gross margins (script output — assumption-driven)

| Scenario (COGS/report)  | Pro ($19, reportsPro/mo) | Lab (rev incl. usage, reportsLab/mo) | 10-pack ($5) |
| ----------------------- | ------------------------ | ------------------------------------ | ------------ |
| Low ($0.20; 3 / 500)    | 92.36%                   | 16.21%                               | 51.10%       |
| Base ($0.08; 4 / 1,000) | 93.84%                   | 43.21%                               | 75.10%       |
| High ($0.03; 6 / 2,500) | 94.57%                   | 63.48%                               | 85.10%       |

**Honest flag:** Lab usage fee is $0.05/report (**measured** price) vs COGS assumptions $0.03–$0.20/report. In Low, every incremental Lab report loses $0.15 before fees; the $99 subscription (plus usage) still yields 16.21% margin at 500 reports/tenant/mo, but scale without COGS reduction or repricing destroys Lab margin. Do not quote Lab margins externally until COGS is invoiced/measured.

## 24-month position (script output — assumption-driven)

| Scenario | Month-24 MRR | Month-24 ARR  | Month-24 contribution/mo | Blended gross margin |
| -------- | ------------ | ------------- | ------------------------ | -------------------- |
| Low      | $393.63      | $4,723.58     | −$782.96                 | 21.89%               |
| Base     | $6,166.06    | $73,992.71    | $2,493.04                | 73.13%               |
| High     | $85,498.47   | $1,025,981.60 | $65,239.17               | 89.47%               |

Read High as an exponential sensitivity ceiling (20%/mo signup growth compounding for 24 months), **not** a forecast. Base contribution turns positive only because Lab usage revenue at assumed volume covers fixed infra + CAC; Low stays negative in every month shown — that is the point of showing it.

## How to make this real (before quoting externally)

1. Replace COGS with (a) OCR/storage vendor quotes and (b) self-hosted Ollama run cost per report (electricity/compute amortisation at measured ~29 s/report CPU latency — **measured** in `docs/performance/BENCHMARKS.md`, cost still assumption until metered).
2. Replace fees with contracted Stripe/Razorpay rates; confirm live INR prices + plan IDs (`[HA]`).
3. Replace growth/conversion/churn/CAC with analytics/billing actuals per `docs/company/metrics-spec.md` (mind emission gaps).
4. Rerun the script; update this file's tables from stdout; commit CSV + inputs together.

## CSV dictionary (`docs/company/financial-model.csv`, 72 rows = 24 mo × 3 scenarios)

`month, scenario` · volumes: `signups_new, free_active, pro_active, lab_tenants, reports_free/pro/lab/total` · money (USD): `revenue_usd, cogs_variable_usd, payment_fees_usd, gross_profit_usd, fixed_infra_usd, acquisition_spend_usd, contribution_usd, mrr_usd, arr_usd` · `gross_margin_pct`.
