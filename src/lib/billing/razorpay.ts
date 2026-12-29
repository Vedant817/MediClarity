// P6 T6.6: the Razorpay provider (INR, UPI Autopay mandates).
//
// The API shape below follows Razorpay's documented Subscriptions API. Live
// docs could not be fetched from this build environment (search unavailable),
// so every network call is isolated here and driven by recorded fixtures in
// tests; a correction stays in this one file. The provider is unusable
// without keys (ProviderUnsupported), never a silent Stripe fallback.

import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { getAppUrl } from "../app-url.ts";
import { serverEnv } from "../env.ts";
import type { SubscriptionSnapshot } from "../subscription-sync.ts";
import type { BillingPlan } from "../../models/subscription.ts";
import {
  assertBillingTestMode,
  BillingConflict,
  ProviderUnsupported,
  type PaymentProvider,
  type ParsedWebhook,
  type RazorpayInvoiceEntity,
} from "./types.ts";

const API = "https://api.razorpay.com/v1";

function credentials(): { keyId: string; keySecret: string } {
  const keyId = serverEnv.RAZORPAY_KEY_ID;
  const keySecret = serverEnv.RAZORPAY_KEY_SECRET;
  if (!keyId || !keySecret) throw new ProviderUnsupported("Razorpay is not configured");
  assertBillingTestMode(keyId, "Razorpay");
  return { keyId, keySecret };
}

async function razorpay(path: string, init: RequestInit = {}): Promise<Record<string, unknown>> {
  const { keyId, keySecret } = credentials();
  const response = await fetch(`${API}${path}`, {
    ...init,
    headers: {
      authorization: `Basic ${Buffer.from(`${keyId}:${keySecret}`).toString("base64")}`,
      "content-type": "application/json",
      ...(init.headers ?? {}),
    },
  });
  if (!response.ok) throw new Error(`Razorpay ${path} failed (${response.status})`);
  return (await response.json()) as Record<string, unknown>;
}

export function razorpayPlanId(
  plan: Exclude<BillingPlan, "free">,
  interval: "month" | "year",
): string | null {
  if (plan === "pro") {
    return interval === "year"
      ? (serverEnv.RAZORPAY_PRO_PLAN_ID_ANNUAL ?? null)
      : (serverEnv.RAZORPAY_PRO_PLAN_ID_MONTHLY ?? null);
  }
  return interval === "year"
    ? (serverEnv.RAZORPAY_LAB_PLAN_ID_ANNUAL ?? null)
    : (serverEnv.RAZORPAY_LAB_PLAN_ID_MONTHLY ?? null);
}

/** An unknown plan id is free, never a paid plan. */
export function planForRazorpayPlanId(planId: string | null | undefined): BillingPlan {
  if (!planId) return "free";
  for (const plan of ["pro", "lab"] as const) {
    for (const interval of ["month", "year"] as const) {
      if (razorpayPlanId(plan, interval) === planId) return plan;
    }
  }
  return "free";
}

/**
 * Razorpay's subscription states into our status vocabulary. Only `active`
 * and `trialing` grant entitlements; everything uncertain maps below that.
 */
export function razorpayStatus(status: string): string {
  switch (status) {
    case "active":
      return "active";
    case "authenticated":
    case "created":
    case "pending":
      return "incomplete";
    case "halted":
      return "past_due";
    case "paused":
      return "paused";
    case "cancelled":
    case "canceled":
    case "completed":
    case "expired":
      return "canceled";
    default:
      return "inactive";
  }
}

export function verifyRazorpaySignature(
  rawBody: string,
  signature: string | null,
  secret: string,
): boolean {
  if (!signature) return false;
  const expected = createHmac("sha256", secret).update(rawBody).digest("hex");
  const given = Buffer.from(signature);
  const wanted = Buffer.from(expected);
  return given.length === wanted.length && timingSafeEqual(given, wanted);
}

type RazorpaySubscriptionEntity = {
  id?: string;
  plan_id?: string;
  customer_id?: string;
  status?: string;
  current_end?: number | null;
  notes?: Record<string, string> | null;
};

export function snapshotFromRazorpayEntity(
  entity: RazorpaySubscriptionEntity,
  eventCreated: number,
): SubscriptionSnapshot | null {
  const userId = entity.notes?.clerkUserId;
  const plan = planForRazorpayPlanId(entity.plan_id);
  // An unattributable or unknown-plan subscription is not ours to grant.
  if (!userId || plan === "free" || !entity.id) return null;
  return {
    userId,
    provider: "razorpay",
    customerId: entity.customer_id ?? "",
    subscriptionId: entity.id,
    plan,
    status: razorpayStatus(entity.status ?? ""),
    currentPeriodEnd: entity.current_end ? new Date(entity.current_end * 1000) : undefined,
    cancelAtPeriodEnd: false,
    eventCreated,
  };
}

export async function cancelRazorpaySubscription(subscriptionId: string): Promise<void> {
  await razorpay(`/subscriptions/${encodeURIComponent(subscriptionId)}/cancel`, {
    method: "POST",
    body: JSON.stringify({ cancel_at_cycle_end: false }),
  });
}

export const razorpayProvider: PaymentProvider = {
  id: "razorpay",

  supportsCurrency(currency) {
    return currency === "INR";
  },

  async createCheckout(input) {
    const planId = razorpayPlanId(input.plan, input.interval);
    if (!planId) {
      throw new ProviderUnsupported(
        `No Razorpay plan is configured for ${input.plan} ${input.interval}`,
      );
    }
    const { default: connectDB } = await import("../db.ts");
    const { default: Subscription } = await import("../../models/subscription.ts");
    await connectDB();
    const existing = await Subscription.findOne({ userId: input.userId });
    if (existing && ["active", "trialing"].includes(existing.status)) {
      throw new BillingConflict(
        "An active plan already exists. Manage it from the billing portal.",
      );
    }
    let customerId = input.customerId ?? null;
    if (!customerId && input.email) {
      const customer = await razorpay("/customers", {
        method: "POST",
        body: JSON.stringify({
          email: input.email,
          notes: { clerkUserId: input.userId },
        }),
      });
      customerId = typeof customer.id === "string" ? customer.id : null;
    }
    const subscription = await razorpay("/subscriptions", {
      method: "POST",
      body: JSON.stringify({
        plan_id: planId,
        // Razorpay bills a fixed number of cycles: ten years of months, or
        // ten years of years. A cancelled mandate stops earlier.
        total_count: input.interval === "year" ? 10 : 120,
        quantity: 1,
        ...(customerId ? { customer_id: customerId } : {}),
        notes: { clerkUserId: input.userId, plan: input.plan },
      }),
    });
    const url = typeof subscription.short_url === "string" ? subscription.short_url : null;
    if (!url) throw new Error("Razorpay did not return an authorization URL");
    return { url, provider: "razorpay" };
  },

  async createPortal(input) {
    // Razorpay has no hosted customer portal like Stripe's. Send the user to
    // the app's own billing settings, where the subscription is managed.
    void input;
    return {
      url: `${getAppUrl()}/dashboard/settings`,
      provider: "razorpay",
      hosted: false,
    };
  },

  async parseWebhook(rawBody, headers): Promise<ParsedWebhook> {
    const secret = serverEnv.RAZORPAY_WEBHOOK_SECRET;
    if (!secret) throw new Error("Razorpay webhook secret is not configured");
    if (!verifyRazorpaySignature(rawBody, headers.get("x-razorpay-signature"), secret)) {
      throw new Error("Invalid Razorpay webhook signature");
    }
    const eventId =
      headers.get("x-razorpay-event-id") || createHash("sha256").update(rawBody).digest("hex");
    const body = JSON.parse(rawBody) as {
      event?: string;
      created_at?: number;
      payload?: {
        subscription?: { entity?: RazorpaySubscriptionEntity };
        invoice?: { entity?: RazorpayInvoiceEntity };
      };
    };
    const type = String(body.event ?? "unknown");
    const entity = body.payload?.subscription?.entity;
    const invoice = body.payload?.invoice?.entity;
    const snapshot = entity
      ? snapshotFromRazorpayEntity(entity, Number(body.created_at ?? Math.floor(Date.now() / 1000)))
      : null;
    if (snapshot) return { kind: "snapshot", eventId, type, snapshot, invoice };
    if (invoice?.id) return { kind: "invoice", eventId, type, invoice };
    return { kind: "ignored", eventId, type };
  },

  async getSubscription(subscriptionId) {
    const entity = await razorpay(`/subscriptions/${encodeURIComponent(subscriptionId)}`);
    return snapshotFromRazorpayEntity(
      entity as RazorpaySubscriptionEntity,
      Math.floor(Date.now() / 1000),
    );
  },
};

// ---------------------------------------------------------------------------
// One-time credit orders (P6 T6.8)
// ---------------------------------------------------------------------------

/** Creates a Razorpay order for a credit pack; the client opens Checkout. */
export async function createCreditOrder(input: {
  userId: string;
  amountInPaise: number;
  credits: number;
  packId: string;
}): Promise<{ orderId: string; keyId: string }> {
  const { keyId } = credentials();
  const order = await razorpay("/orders", {
    method: "POST",
    body: JSON.stringify({
      amount: input.amountInPaise,
      currency: "INR",
      notes: {
        clerkUserId: input.userId,
        credits: String(input.credits),
        packId: input.packId,
      },
    }),
  });
  if (typeof order.id !== "string") throw new Error("Razorpay did not return an order id");
  return { orderId: order.id, keyId };
}

/** The order's server-side record, so a client cannot claim another pack. */
export async function fetchCreditOrder(orderId: string): Promise<{
  amount: number;
  currency: string;
  status: string;
  notes: Record<string, string>;
} | null> {
  const order = await razorpay(`/orders/${encodeURIComponent(orderId)}`);
  if (typeof order.id !== "string") return null;
  return {
    amount: Number(order.amount),
    currency: typeof order.currency === "string" ? order.currency : "",
    status: typeof order.status === "string" ? order.status : "",
    notes: (order.notes ?? {}) as Record<string, string>,
  };
}

/** Checkout's payment signature: HMAC-SHA256(`order_id|payment_id`). */
export function verifyPaymentSignature(input: {
  orderId: string;
  paymentId: string;
  signature: string;
}): boolean {
  const secret = serverEnv.RAZORPAY_KEY_SECRET;
  if (!secret) return false;
  const expected = createHmac("sha256", secret)
    .update(`${input.orderId}|${input.paymentId}`)
    .digest("hex");
  const given = Buffer.from(input.signature);
  const wanted = Buffer.from(expected);
  return given.length === wanted.length && timingSafeEqual(given, wanted);
}
