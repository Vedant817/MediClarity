# ADR-0013: Two payment providers, one entitlement path

- Status: accepted
- Date: 2026-12-10
- Task: P6 T6.6 (INR pricing + Razorpay/UPI)

## Context

The product prices in USD through Stripe today, but its users are in India,
where UPI Autopay is the familiar recurring payment and Stripe's INR coverage
is not something this project can assume. The playbook asks for a
`PaymentProvider` interface with Stripe and Razorpay implementations,
multi-currency catalog, GST invoice fields, and entitlement parity.

At build time, Razorpay's live documentation could not be reached from this
environment (web search unavailable), and no Razorpay account exists, so no
network call could be verified. RBI e-mandate rules also change and need a
current reading.

## Decision

1. **Currency picks the provider.** `providerFor(currency)` returns Stripe for
   USD and Razorpay for INR. There is no silent cross-provider fallback: a
   missing Razorpay key returns `ProviderUnsupported`, never a Stripe charge in
   the wrong currency.
2. **The catalog is the only price source.** `PRODUCT_CATALOG` now carries
   `prices: { USD: {...}, INR: {...} }` with monthly and annual points. The INR
   points are proposed experiment values as configuration, not claims; a human
   sets the final INR prices.
3. **Entitlements never see the provider.** Both providers produce a
   `SubscriptionSnapshot`, applied through the T2.13 monotonic guard. A test
   proves that the same plan through either provider yields identical
   entitlements, and a matrix test covers cancel/upgrade/downgrade/expiry.
4. **Webhooks are verified and idempotent.** Razorpay's
   `X-Razorpay-Signature` is HMAC-SHA256 over the raw body; the event is then
   claimed once in `ProcessedWebhookEvent` and applied like Stripe's.
5. **Razorpay's API shape is isolated in one file.** Because live docs could
   not be checked, `src/lib/billing/razorpay.ts` is the only place that knows
   the REST shape, and tests drive it with a recorded fixture. The first real
   integration (HA-010) should re-check it against the current docs.
6. **No hosted Razorpay portal is assumed.** `createPortal` returns the app's
   own settings URL with `hosted: false`, while Stripe keeps its hosted portal.
7. **GST invoice details are optional and per user** (`BillingProfile`:
   legal name, GSTIN, address). The GSTIN is format-validated; an accountant
   reviews the actual invoice fields (HA-010).

## Consequences

- USD checkout keeps working unchanged; INR checkout is testable but not
  live until Razorpay keys, plan IDs and the final prices exist.
- Annual Stripe billing is not configured (no annual Stripe price IDs yet), so
  the Stripe provider refuses it explicitly instead of mispricing it; Razorpay
  annual is available once its plan IDs are set.
- RBI e-mandate compliance, GST registration and the Stripe India/US entity
  question are human decisions tracked in HA-010.
