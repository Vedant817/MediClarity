import Link from "next/link";

export const metadata = { title: "Refunds | MediClarity" };

export default function RefundPage() {
  return (
    <main className="wash-field min-h-screen bg-brand-cream px-5 py-12 text-brand-pine">
      <article className="mx-auto max-w-3xl space-y-8 border border-brand-line bg-card rounded-[24px] p-6 shadow-sm md:p-10">
        <Link className="font-mono text-sm text-brand-teal-deep underline" href="/">
          ← MediClarity
        </Link>
        <div>
          <p className="font-mono text-xs uppercase tracking-[0.2em] text-brand-teal">
            Refund policy · launch draft
          </p>
          <h1 className="mt-3 text-4xl font-semibold">Payments, cancellation and refunds</h1>
          <p className="mt-3 text-sm text-brand-muted">
            Last updated 13 December 2026. This draft requires legal and accounting review
            (including GST treatment) before commercial launch.
          </p>
        </div>
        <section className="space-y-3">
          <h2 className="text-xl font-semibold">Subscriptions</h2>
          <p>
            Paid plans are billed in advance for each monthly or annual period through Stripe (USD)
            or Razorpay (INR, including UPI Autopay mandates where available). You can cancel at any
            time from the billing portal; cancellation takes effect at the end of the current paid
            period, and your reports remain readable afterwards.
          </p>
        </section>
        <section className="space-y-3">
          <h2 className="text-xl font-semibold">Failed payments</h2>
          <p>
            If a renewal payment fails, the provider retries automatically under its own retry
            policy. Your paid features remain available until the end of the already-paid period;
            after that the account returns to the free plan. Your data is never deleted because of a
            failed payment.
          </p>
        </section>
        <section className="space-y-3">
          <h2 className="text-xl font-semibold">Refunds</h2>
          <p>
            Refunds are handled by the payment provider under its rules and our applicable legal
            obligations: duplicate charges are refunded in full; for other cases, contact us within
            7 days of the charge and we will review in good faith. Approved refunds are returned to
            the original payment method; timelines depend on your bank or UPI app. One-time credit
            packs are refundable only if unused.
          </p>
        </section>
        <section className="space-y-3">
          <h2 className="text-xl font-semibold">Invoices</h2>
          <p>
            Every payment produces a provider invoice available from your payment provider&apos;s
            billing portal (open Settings → Billing → Manage billing). If you provided GST details
            in your billing profile, they are shown with each invoice for your records. Tax
            treatment is confirmed with our accountants before commercial launch.
          </p>
        </section>
      </article>
    </main>
  );
}
