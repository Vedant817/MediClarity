// P6 T6.6: one payment-provider contract.
//
// Stripe serves USD, Razorpay serves INR (UPI Autopay mandates). Everything
// that changes an entitlement goes through the provider-neutral snapshot in
// subscription-sync, so the two providers cannot drift apart.

import type { Currency } from "@/config/product";
import type { SubscriptionSnapshot } from "@/lib/subscription-sync";
import type { BillingPlan } from "@/models/subscription";

export type PaymentProviderId = "stripe" | "razorpay";

export type CheckoutInput = {
  userId: string;
  plan: Exclude<BillingPlan, "free">;
  currency: Currency;
  interval: "month" | "year";
  /** Provider customer to reuse, when one exists. */
  customerId?: string | null;
  /** The signed-in account's email, for providers that need a customer. */
  email?: string | null;
};

export type CheckoutResult = { url: string; provider: PaymentProviderId };

export type PortalInput = { userId: string; customerId: string };

export type PortalResult = {
  url: string;
  provider: PaymentProviderId;
  /** Whether the provider hosts the management UI (Stripe) or not (Razorpay). */
  hosted: boolean;
};

export type ParsedWebhook =
  | { kind: "snapshot"; eventId: string; type: string; snapshot: SubscriptionSnapshot }
  | { kind: "ignored"; eventId: string; type: string };

export interface PaymentProvider {
  id: PaymentProviderId;
  supportsCurrency(currency: Currency): boolean;
  createCheckout(input: CheckoutInput): Promise<CheckoutResult>;
  createPortal(input: PortalInput): Promise<PortalResult>;
  /** Verifies the signature and maps the event; throws on an invalid signature. */
  parseWebhook(rawBody: string, headers: Headers): Promise<ParsedWebhook>;
  getSubscription(subscriptionId: string): Promise<SubscriptionSnapshot | null>;
}

export class ProviderUnsupported extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProviderUnsupported";
  }
}

/** An active subscription already exists; the caller answers 409. */
export class BillingConflict extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BillingConflict";
  }
}
