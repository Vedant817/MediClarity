import Link from "next/link";
import { redirect } from "next/navigation";
import { auth } from "@clerk/nextjs/server";
import { ArrowLeft, Check } from "lucide-react";
import AiDisclaimer from "@/components/AiDisclaimer";
import { BillingButton } from "@/components/BillingButton";
import { Button } from "@/components/ui/button";
import { getPlanDisplay } from "@/config/pricing-display";
import { isCurrency, SUPPORTED_CURRENCIES, type Currency } from "@/config/product";
import { getEntitlements } from "@/lib/entitlements";

/**
 * Authenticated plan purchase page. Logged-in users land here after
 * signing in to buy (instead of being dropped on the dashboard), and
 * every in-app "Compare plans / View plans" link points here instead of
 * the marketing anchor. Logged-out visitors are bounced to login first
 * and return here afterwards.
 */
export default async function PricingPage({
  searchParams,
}: {
  searchParams: Promise<{ billing?: string; currency?: string }>;
}) {
  const { userId } = await auth();
  if (!userId) redirect(`/login?redirect_url=${encodeURIComponent("/pricing")}`);

  const [{ billing, currency: currencyParam }, entitlements] = await Promise.all([
    searchParams,
    getEntitlements(userId),
  ]);
  const currentPlan = entitlements.plan;
  // The billing country is the user's choice; nothing is inferred from IP.
  const currency: Currency = isCurrency(currencyParam) ? currencyParam : "USD";
  const plans = getPlanDisplay(currency);

  return (
    <main className="min-h-screen bg-brand-cream text-brand-pine">
      <div className="mx-auto max-w-7xl px-5 py-12 lg:px-8">
        <Link
          href="/dashboard"
          className="inline-flex items-center gap-2 font-mono text-sm text-brand-teal underline"
        >
          <ArrowLeft className="size-4" aria-hidden="true" /> Back to dashboard
        </Link>
        <div className="mt-6 max-w-2xl">
          <p className="font-mono text-xs font-semibold uppercase tracking-[0.2em] text-brand-teal">
            Plans & billing
          </p>
          <h1 className="mt-4 text-4xl font-semibold tracking-tight">
            Understand, track, and share your lab record.
          </h1>
          <p className="mt-4 text-brand-muted">
            Current plan: <strong className="capitalize">{currentPlan}</strong>. Free covers an
            occasional report; Pro keeps the timeline going with trends and sharing. Recurring plans
            are managed through your payment provider.
          </p>
        </div>

        {billing === "cancelled" && (
          <p
            className="mt-6 border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950"
            role="status"
          >
            Checkout was cancelled. No charge was made — pick a plan below whenever you are ready.
          </p>
        )}

        <div className="mt-8 flex items-center gap-2" role="group" aria-label="Currency">
          <span className="text-sm text-brand-muted">Show prices in</span>
          {SUPPORTED_CURRENCIES.map((option) => (
            <Button
              key={option}
              asChild
              size="sm"
              variant={option === currency ? "default" : "outline"}
              className={
                option === currency ? "bg-brand-teal hover:bg-[#085f59]" : "border-brand-pine/30"
              }
            >
              <Link href={`/pricing?currency=${option}`} aria-pressed={option === currency}>
                {option}
              </Link>
            </Button>
          ))}
        </div>

        <div className="mt-6 grid gap-5 lg:grid-cols-3">
          {plans.map((plan) => {
            const isCurrent =
              (plan.action === "free" && currentPlan === "free") || plan.action === currentPlan;
            return (
              <article
                key={plan.name}
                className={`flex flex-col rounded-2xl border p-7 ${
                  plan.name === "Pro"
                    ? "border-brand-teal bg-brand-surface shadow-[7px_7px_0_var(--brand-teal)]"
                    : "border-brand-pine/20 bg-brand-surface"
                }`}
              >
                <p className="font-mono text-xs uppercase tracking-widest text-brand-teal">
                  {plan.name}
                </p>
                <div className="mt-5 flex items-end gap-2">
                  <span className="text-5xl font-semibold tracking-tight">{plan.price}</span>
                  <span className="pb-1 text-sm text-[#687c78]">{plan.suffix}</span>
                </div>
                <p className="mt-4 text-sm text-brand-muted">{plan.description}</p>
                <ul className="my-7 flex-1 space-y-3">
                  {plan.features.map((feature) => (
                    <li key={feature} className="flex gap-2 text-sm">
                      <Check
                        className="mt-0.5 size-4 shrink-0 text-brand-teal"
                        aria-hidden="true"
                      />
                      {feature}
                    </li>
                  ))}
                </ul>
                {isCurrent ? (
                  <p className="w-full rounded-md border border-brand-teal/40 bg-brand-teal/10 px-4 py-2 text-center text-sm font-semibold text-brand-teal">
                    Current plan
                  </p>
                ) : plan.action === "free" ? (
                  <Button asChild variant="outline" className="w-full border-brand-pine/30">
                    <Link href="/dashboard">Continue with Free</Link>
                  </Button>
                ) : (
                  <BillingButton plan={plan.action} currency={currency}>
                    Choose {plan.name}
                  </BillingButton>
                )}
              </article>
            );
          })}
        </div>

        <p className="mt-8 text-sm text-brand-muted">
          Need invoices, payment methods, or cancellation?{" "}
          <Link className="font-semibold text-brand-teal underline" href="/dashboard/settings">
            Manage billing in settings
          </Link>
          .
        </p>

        <div className="mt-8 max-w-3xl">
          <AiDisclaimer variant="summary" />
        </div>
      </div>
    </main>
  );
}
