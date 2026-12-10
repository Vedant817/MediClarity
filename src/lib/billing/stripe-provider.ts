import type Stripe from "stripe";
import { getAppUrl } from "@/lib/app-url";
import { serverEnv } from "@/lib/env";
import { getCheckoutPriceIds, getStripe, validateBillingCatalog } from "@/lib/stripe";
import { snapshotFromStripeSubscription } from "@/lib/stripe-events";
import Subscription from "@/models/subscription";
import {
  BillingConflict,
  ProviderUnsupported,
  type PaymentProvider,
  type ParsedWebhook,
} from "./types";

/** Stripe serves the USD price set. */
export const stripeProvider: PaymentProvider = {
  id: "stripe",

  supportsCurrency(currency) {
    return currency === "USD";
  },

  async createCheckout(input) {
    if (input.interval === "year") {
      // The annual Stripe price IDs are deployment configuration that does
      // not exist yet; the catalog point is display-only until a human
      // provisions them (HA-010).
      throw new ProviderUnsupported("Annual Stripe billing is not configured yet");
    }
    const stripe = getStripe();
    await validateBillingCatalog(input.plan);
    const existing = await Subscription.findOne({ userId: input.userId });
    if (existing && ["active", "trialing"].includes(existing.status)) {
      throw new BillingConflict(
        "An active plan already exists. Manage it from the billing portal.",
      );
    }
    let customerId = existing?.stripeCustomerId as string | undefined;
    if (!customerId) {
      const customer = await stripe.customers.create({
        metadata: { clerkUserId: input.userId },
      });
      customerId = customer.id;
      await Subscription.findOneAndUpdate(
        { userId: input.userId },
        {
          $set: { stripeCustomerId: customerId, provider: "stripe" },
          $setOnInsert: { plan: "free", status: "inactive" },
        },
        { upsert: true, new: true, setDefaultsOnInsert: true },
      );
    }

    const appUrl = getAppUrl();
    const session = await stripe.checkout.sessions.create({
      mode: "subscription",
      customer: customerId,
      line_items: getCheckoutPriceIds(input.plan).map((price, index) =>
        input.plan === "lab" && index === 1 ? { price } : { price, quantity: 1 },
      ),
      allow_promotion_codes: true,
      success_url: `${appUrl}/dashboard?billing=success`,
      cancel_url: `${appUrl}/pricing?billing=cancelled`,
      client_reference_id: input.userId,
      metadata: { clerkUserId: input.userId, plan: input.plan },
      subscription_data: { metadata: { clerkUserId: input.userId, plan: input.plan } },
    });
    if (!session.url) throw new Error("Stripe did not return a Checkout URL");
    return { url: session.url, provider: "stripe" };
  },

  async createPortal(input) {
    const session = await getStripe().billingPortal.sessions.create({
      customer: input.customerId,
      return_url: `${getAppUrl()}/dashboard/settings`,
    });
    return { url: session.url, provider: "stripe", hosted: true };
  },

  async parseWebhook(rawBody, headers): Promise<ParsedWebhook> {
    const signature = headers.get("stripe-signature");
    const secret = serverEnv.STRIPE_WEBHOOK_SECRET;
    if (!signature || !secret) throw new Error("Stripe webhook signature is not configured");
    const event = getStripe().webhooks.constructEvent(rawBody, signature, secret);
    if (event.type.startsWith("customer.subscription.")) {
      const subscription = event.data.object as Stripe.Subscription;
      return {
        kind: "snapshot",
        eventId: event.id,
        type: event.type,
        snapshot: snapshotFromStripeSubscription(subscription, event.created),
      };
    }
    return { kind: "ignored", eventId: event.id, type: event.type };
  },

  async getSubscription(subscriptionId) {
    const subscription = await getStripe().subscriptions.retrieve(subscriptionId);
    return snapshotFromStripeSubscription(subscription, Math.floor(Date.now() / 1000));
  },
};
