import { logger } from "@/lib/logger";
import { recordCount } from "@/lib/telemetry";
import { serverEnv } from "../../../../lib/env.ts";
import { NextResponse } from "next/server";
import type Stripe from "stripe";
import connectDB from "@/lib/db";
import { getStripe } from "@/lib/stripe";
import { handleStripeEvent, type StripeEventDeps } from "@/lib/stripe-events";
import { applySubscriptionSnapshot } from "@/lib/subscription-sync";
import { claimWebhookEventForRetry, finishWebhookEvent } from "@/lib/webhook-events";
import { grantCredits } from "@/lib/credits";
import { recordInvoice } from "@/lib/invoices";

export const runtime = "nodejs";

/**
 * Stripe webhook. The signature is verified before anything is stored; the
 * event is then claimed (idempotency) and applied through the monotonic
 * subscription guard, so duplicates and late deliveries cannot change state.
 */
export async function POST(request: Request) {
  const signature = request.headers.get("stripe-signature");
  const webhookSecret = serverEnv.STRIPE_WEBHOOK_SECRET;
  if (!signature || !webhookSecret) {
    return NextResponse.json(
      { error: "Webhook signature configuration is missing" },
      { status: 400 },
    );
  }

  let event: Stripe.Event;
  try {
    const rawBody = await request.text();
    event = getStripe().webhooks.constructEvent(rawBody, signature, webhookSecret);
  } catch (error) {
    logger.error({ err: error }, "Rejected Stripe webhook");
    recordCount("mediclarity.webhook.failures", 1, {
      "pipeline.step": "stripe_webhook",
      "error.type": "signature",
    });
    return NextResponse.json({ error: "Invalid webhook signature" }, { status: 400 });
  }

  try {
    await connectDB();
    const deps: StripeEventDeps = {
      retrieveSubscription: (id) => getStripe().subscriptions.retrieve(id),
      apply: applySubscriptionSnapshot,
      claim: claimWebhookEventForRetry,
      finish: finishWebhookEvent,
      grantCredits,
      recordInvoice: (input) => recordInvoice({ ...input, provider: "stripe" }),
    };
    const outcome = await handleStripeEvent(event, deps);
    return NextResponse.json({ received: true, duplicate: outcome === "duplicate" });
  } catch (error) {
    logger.error({ err: error, eventId: event.id }, "Failed to process Stripe event");
    recordCount("mediclarity.webhook.failures", 1, {
      "pipeline.step": "stripe_webhook",
      "error.type": "processing",
    });
    return NextResponse.json({ error: "Webhook processing failed" }, { status: 500 });
  }
}
