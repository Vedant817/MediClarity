# Funnel definitions (P5 T5.6)

Events come only from `src/lib/analytics.ts` (`EVENT_SPECS`). Person ids are
HMAC pseudonyms, so a funnel counts people, not identities. No funnel may use a
property that names an analyte, a value or a range.

## Activation (Aha moment)

> A new user uploads a report and views the result within 24 hours of signup.

1. `signup_completed`
2. `report_upload_started`
3. `report_processed` with `success = true`
4. `results_viewed` within 24h of step 1

Report the step-to-step conversion and the median time from signup to step 4.
A failure event between steps 2 and 3 (`report_failed`) is a drop-off reason, not
a different funnel.

## Free → Pro conversion

1. `paywall_shown` (`feature` property tells which gate)
2. `checkout_started`
3. `subscription_started`

Report conversion per `feature` and per `plan`, plus 30-day churn from
`subscription_canceled`. `paywall_shown` fires on every render of the gate, so
the funnel deduplicates by person + day.

## Week-4 retention

> A signup cohort user is retained in week 4 when they either processed a
> report or viewed a trend during days 22–28.

Events: `report_processed` (success) or `trend_viewed`, counted once per person
per week. Report W1/W2/W3/W4 curves by signup week.

## Report reliability

`report_failed / (report_processed + report_failed)` overall and by
`errorClass`. This is an operational rate, not a product funnel; it should feed
the SLO in `docs/ops/SLO.md`.

## Lab API adoption

1. `api_key_created`
2. `api_report_processed` (repeat within 7 days = an active integration)

## Guardrails

- An event with a property outside `EVENT_SPECS` is dropped before transport;
  a dashboard must never depend on such a property existing.
- `docs/agent/PROGRESS.md` tracks the task ledger, including events that are
  defined but not yet emitted from their surfaces.
