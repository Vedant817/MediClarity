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

export type RazorpayInvoiceEntity = {
  id: string;
  invoice_number?: string | null;
  status?: string;
  amount?: number;
  currency?: string;
  subscription_id?: string | null;
  short_url?: string | null;
  created_at?: number;
};

export type ParsedWebhook =
  | {
      kind: "snapshot";
      eventId: string;
      type: string;
      snapshot: SubscriptionSnapshot;
      invoice?: RazorpayInvoiceEntity;
    }
  | { kind: "invoice"; eventId: string; type: string; invoice: RazorpayInvoiceEntity }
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

import { serverEnv } from "../env.ts";

/**
 * Test-mode enforcement (Goal 6/7): live provider keys are refused
 * unless ALLOW_LIVE_BILLING=true is set by the operator (HA-010).
 * Test keys (rzp_test_ / sk_test_) always pass.
 */
export function assertBillingTestMode(keyId: string, providerLabel: string): void {
  const isLive =
    keyId.startsWith("rzp_live_") || keyId.startsWith("sk_live_") || keyId.startsWith("rk_live_");
  if (isLive && serverEnv.ALLOW_LIVE_BILLING !== "true") {
    throw new ProviderUnsupported(
      `${providerLabel} live keys are disabled (test mode only until ALLOW_LIVE_BILLING=true)`,
    );
  }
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
