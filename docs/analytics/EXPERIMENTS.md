# Experiment policy and guardrails

_Last updated: 2026-12-10. Framework: `src/lib/flags.ts` (P6 T6.9)._

## How a flag is evaluated

1. **Kill switch.** `FLAG_KILL_SWITCHES` lists flags forced to control. Unset
   means every flag is at control (the safe default); `none` enables all.
2. **PostHog**, when `POSTHOG_API_KEY` and `POSTHOG_HOST` are configured and
   reachable within 800 ms. Only a variant declared in `FLAGS` is accepted.
3. **Deterministic bucketing**: SHA-256 of `flag:userId`, so an unavailable
   flag service never changes a user's variant mid-session.

## Rules

- **Never experiment on clinical content**: no flag may change a disclaimer,
  a critical-value banner, an emergency message, a reference range, or a
  summary's meaning. The flags exist for commercial and presentation choices.
- **A flag ships at control.** Enabling it for real users is a human decision
  after the guardrails below have owners.
- **Prices are not silently varied.** `inr_price_points` changes what is
  _displayed_ from the catalog; the charged amount is whatever the provider
  price ID says, and a human confirms final INR prices (HA-010).
- Every experiment gets a decision date and a kill-switch owner before launch.

## Flags

### `paywall_copy`

- Hypothesis: naming the benefit ("keep your timeline going") converts better
  than the neutral limit message at the second report.
- Variants: `control`, `benefit`.
- Primary: `checkout_started` after `paywall_shown`.
- Guardrails: support contacts, refund rate, cancellation within 7 days.
- Stop if any guardrail moves adversely by more than its baseline noise.

### `annual_default`

- Hypothesis: highlighting the annual plan first increases annual mix without
  hurting checkout completion.
- Variants: `monthly` (control), `annual`.
- Primary: annual share of `checkout_started`.
- Guardrails: checkout completion, refund rate, 30-day cancellation.

### `inr_price_points`

- Hypothesis: the lower proposed INR point converts enough more to raise
  revenue per visitor.
- Variants: `catalog`, `experiment` (both are config values, not claims).
- Primary: INR `checkout_started` and completed purchases.
- Guardrails: refund rate, ARPU by currency, support contacts.
- Requires HA-010 (final prices, GST) before any real user sees a charge.

## Reading a result

- Wait for both a minimum sample (at least 100 conversions per arm or four
  weeks, whichever is later) and a full billing cycle before deciding.
- Report the guardrails next to the primary metric; a lift that raises refunds
  is not a win.
- Record the decision (ship, iterate, kill) in `docs/agent/PROGRESS.md`.
