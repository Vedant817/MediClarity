// T2.13: apply Stripe webhook events idempotently and in order.
//
// The event payload is never trusted as the final state: for subscription
// events the subscription is re-fetched from Stripe, and the snapshot is
// applied through the monotonic guard in subscription-sync. A duplicate
// delivery is acknowledged without running the handler again.

import type Stripe from "stripe";
import { planForPrices } from "./stripe.ts";
import type { ApplyResult, SubscriptionSnapshot } from "./subscription-sync.ts";

export type StripeEventDeps = {
  retrieveSubscription: (id: string) => Promise<Stripe.Subscription>;
  apply: (snapshot: SubscriptionSnapshot) => Promise<ApplyResult>;
  claim: (input: {
    provider: "stripe";
    eventId: string;
    type: string;
    created: number;
  }) => Promise<string | null>;
  finish: (claimId: string, status: "processed" | "failed", error?: unknown) => Promise<void>;
  /** Captures invoice snapshots for the user's invoice list (Goal 6/7). */
  recordInvoice?: (input: {
    userId: string;
    providerInvoiceId: string;
    number?: string;
    status: string;
    amountMinor: number;
    currency: string;
    hostedUrl?: string;
    subscriptionId?: string;
    issuedAt?: Date;
  }) => Promise<unknown>;
  /** Grants a purchased credit pack (P6 T6.8). */
  grantCredits?: (input: {
    userId: string;
    amount: number;
    idempotencyKey: string;
    reason?: string;
  }) => Promise<unknown>;
};

function customerIdOf(subscription: Stripe.Subscription): string {
  return typeof subscription.customer === "string"
    ? subscription.customer
    : subscription.customer.id;
}

function periodEnd(subscription: Stripe.Subscription): Date | undefined {
  const timestamps = subscription.items.data
    .map((item) => item.current_period_end)
    .filter((value): value is number => typeof value === "number");
  return timestamps.length ? new Date(Math.max(...timestamps) * 1000) : undefined;
}

export function snapshotFromStripeSubscription(
  subscription: Stripe.Subscription,
  eventCreated: number,
  fallbackUserId?: string | null,
): SubscriptionSnapshot {
  const userId = subscription.metadata.clerkUserId || fallbackUserId;
  if (!userId) throw new Error(`Stripe subscription ${subscription.id} has no Clerk user ID`);
  const { plan } = planForPrices(subscription.items.data.map((item) => item.price.id));
  return {
    userId,
    provider: "stripe",
    customerId: customerIdOf(subscription),
    subscriptionId: subscription.id,
    plan,
    status: subscription.status,
    currentPeriodEnd: periodEnd(subscription),
    cancelAtPeriodEnd: subscription.cancel_at_period_end,
    eventCreated,
  };
}

function subscriptionIdOf(value: unknown): string | null {
  if (!value) return null;
  if (typeof value === "string") return value;
  const id = (value as { id?: unknown }).id;
  return typeof id === "string" ? id : null;
}

export async function handleStripeEvent(
  event: Stripe.Event,
  deps: StripeEventDeps,
): Promise<"processed" | "duplicate"> {
  const claimId = await deps.claim({
    provider: "stripe",
    eventId: event.id,
    type: event.type,
    created: event.created,
  });
  if (!claimId) return "duplicate";

  try {
    let subscriptionId: string | null = null;
    let fallbackUserId: string | null = null;

    if (event.type === "checkout.session.completed") {
      const session = event.data.object as Stripe.Checkout.Session;
      // A one-time credit pack is not a subscription: grant it only once paid, idempotently.
      if (session.mode === "payment" && session.metadata?.kind === "credits") {
        const userId = session.client_reference_id ?? session.metadata.clerkUserId;
        const credits = Number(session.metadata.credits);
        if (
          session.payment_status === "paid" &&
          userId &&
          Number.isInteger(credits) &&
          credits > 0 &&
          deps.grantCredits
        ) {
          await deps.grantCredits({
            userId,
            amount: credits,
            idempotencyKey: `stripe:${session.id}`,
            reason: "credit pack",
          });
        }
        await deps.finish(claimId, "processed");
        return "processed";
      }
      subscriptionId = subscriptionIdOf(session.subscription);
      fallbackUserId = session.client_reference_id ?? null;
    } else if (event.type.startsWith("customer.subscription.")) {
      subscriptionId = (event.data.object as Stripe.Subscription).id;
    }
    let invoiceToRecord: Stripe.Invoice | null = null;
    if (event.type.startsWith("invoice.")) {
      invoiceToRecord = event.data.object as Stripe.Invoice;
      subscriptionId = subscriptionIdOf(
        (invoiceToRecord as unknown as { subscription?: unknown }).subscription,
      );
    }

    if (subscriptionId) {
      let subscription: Stripe.Subscription;
      try {
        subscription = await deps.retrieveSubscription(subscriptionId);
      } catch (error) {
        // A deleted subscription can no longer be fetched; its event payload
        // is then the authoritative last state.
        if (event.type === "customer.subscription.deleted") {
          subscription = event.data.object as Stripe.Subscription;
        } else if (
          invoiceToRecord &&
          ((error as { statusCode?: number })?.statusCode === 404 ||
            (error as { code?: string })?.code === "resource_missing")
        ) {
          // Subscription already gone at Stripe (deleted/erased account):
          // acknowledge the invoice instead of retrying forever (m-7).
          await deps.finish(claimId, "processed");
          return "processed";
        } else {
          throw error;
        }
      }
      let snapshot: SubscriptionSnapshot;
      try {
        snapshot = snapshotFromStripeSubscription(subscription, event.created, fallbackUserId);
      } catch (err) {
        // Invoice for a subscription with no Clerk attribution can never
        // become attributable: acknowledge instead of retrying forever
        // (SysDesign m-7 poison pill).
        if (invoiceToRecord && err instanceof Error && err.message.includes("no Clerk user ID")) {
          await deps.finish(claimId, "processed");
          return "processed";
        }
        throw err;
      }
      await deps.apply(snapshot);
      if (invoiceToRecord && deps.recordInvoice) {
        await deps.recordInvoice({
          userId: snapshot.userId,
          providerInvoiceId: invoiceToRecord.id,
          number: invoiceToRecord.number ?? undefined,
          status: invoiceToRecord.status ?? "unknown",
          amountMinor: invoiceToRecord.amount_paid ?? invoiceToRecord.total ?? 0,
          currency: invoiceToRecord.currency,
          hostedUrl: invoiceToRecord.hosted_invoice_url ?? undefined,
          subscriptionId: subscription.id,
          issuedAt: invoiceToRecord.created ? new Date(invoiceToRecord.created * 1000) : undefined,
        });
      }
    }

    await deps.finish(claimId, "processed");
    return "processed";
  } catch (error) {
    await deps.finish(claimId, "failed", error);
    throw error;
  }
}
