# Investor update template (T12.10) — monthly

_Status: template only. Copy monthly; never edit definitions here — definitions live in `docs/company/metrics-spec.md` and change only with a spec update. Fill `[brackets]` from analytics/billing exports; leave `[TBD]` rather than estimating. Label every number measured / sourced / assumption._

**Month:** [YYYY-MM] · **Period:** [start–end] · **Prepared by:** [TBD by founder]

## Highlights (measured only; ≤3 bullets)

- [Shipped / validated / learned this month — link repo artifacts, e.g. `/accuracy` deltas.]
- [Biggest miss and what changed because of it.]

## Metrics (formulas: `docs/company/metrics-spec.md`)

| Metric                                | Definition ref     | This month                            | Last month | Source                               | Caveat                                              |
| ------------------------------------- | ------------------ | ------------------------------------- | ---------- | ------------------------------------ | --------------------------------------------------- |
| Signups (distinct)                    | §2 Activation      | [TBD]                                 | [TBD]      | Account DB / events*                 | *`signup_completed` emission pending — state source |
| Activation % (≤24 h)                  | §2 Activation      | [UNMEASURED until emission; or value] | [TBD]      | Events                               | Proxy must be labelled proxy                        |
| Upload success rate                   | §2 Reliability     | [TBD]                                 | [TBD]      | `report_processed`/`report_failed`   | By modality/errorClass in appendix                  |
| W4 retention %                        | §2 W4              | [TBD / partial]                       | [TBD]      | Events                               | Partial until `trend_viewed` verified               |
| Paywall→paid % (Pro/Lab)              | §2 Conversion      | [TBD]                                 | [TBD]      | Events + billing ledger              | Per feature/plan                                    |
| Active Pro / Lab tenants              | §2 MRR             | [TBD]                                 | [TBD]      | Billing ledger                       | Events are signals, ledger is truth                 |
| MRR / ARR                             | §2 MRR/ARR         | [TBD]                                 | [TBD]      | Billing ledger (annual ÷12)          | State currencies separately                         |
| COGS/report                           | §2 COGS            | [TBD + $ range]                       | [TBD]      | Invoices/metering                    | Offline until SLO cost SLI emits                    |
| Gross margin % (by plan)              | §2 COGS            | [TBD]                                 | [TBD]      | Model inputs → actuals               | Assumption vs invoiced — say which                  |
| Lab API reports / active integrations | §2 Lab API         | [TBD]                                 | [TBD]      | `api_report_processed` / server logs | Repeat ≤7 d = active                                |
| Churn % / Refund rate $               | §2 Refunds & churn | [TBD]                                 | [TBD]      | Billing ledger                       | Gross vs net stated                                 |
| Cash / runway (months)                | —                  | [TBD by founder]                      | [TBD]      | Bank/provider records                | Never estimate                                      |

## Product & accuracy

- Shipped: [links to commits/docs]
- Accuracy deltas (**measured** only): [e.g. `/accuracy` figure changes with artifact refs; honest misses included]
- Incidents/feedback themes (no PHI, no patient stories): [TBD]

## GTM & pilots (real only)

- Labs/clinics/communities contacted (human-sent): [count + outcomes, real names only with permission]
- Pilots active: [TBD by founder — real only; LOIs/contracts only if signed]
- Channel notes vs `docs/company/launch-plan.md`: [what worked/broke]

## Financials

- Revenue collected: [TBD] · Refunds: [TBD] · Variable COGS: [TBD] · Fixed infra: [TBD]
- Model scenario tracking: Low/Base/High from `docs/company/financial-model.csv` vs actuals — [which scenario are we tracking?]
- Pricing changes (if any): [must match `src/config/product.ts` before announcing]

## Risks, blockers & asks

- Top risk this month: [accuracy / privacy-legal HA / distribution / solo bandwidth]
- Blocked on human (`[HA]`): [credentials, legal review HA-008, deployments, sends]
- Asks of investors/advisors: [specific, small, dated]

## Appendix

- Event-emission caveats this month (re-grep `EVENT_SPECS` call sites per `metrics-spec.md` §1): [list]
- SLO burn vs targets (`docs/ops/SLO.md` — targets ≠ results): [TBD]
