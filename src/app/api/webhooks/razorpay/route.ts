// P6 T6.6: Razorpay webhook.
//
// The signature is verified over the raw body before anything is stored; the
// event is then claimed once (T2.13) and applied through the monotonic
// subscription guard, so duplicate or late deliveries cannot change state.

import { logger } from "@/lib/logger";
import { recordCount } from "@/lib/telemetry";
import { NextResponse } from "next/server";
import connectDB from "@/lib/db";
import { razorpayProvider } from "@/lib/billing/razorpay";
import { applySubscriptionSnapshot } from "@/lib/subscription-sync";
import { claimWebhookEventForRetry, finishWebhookEvent } from "@/lib/webhook-events";

export const runtime = "nodejs";

export async function POST(request: Request) {
  const rawBody = await request.text();

  let parsed;
  try {
    parsed = await razorpayProvider.parseWebhook(rawBody, request.headers);
  } catch (error) {
    logger.error({ err: error }, "Rejected Razorpay webhook");
    recordCount("mediclarity.webhook.failures", 1, {
      "pipeline.step": "razorpay_webhook",
      "error.type": "signature",
    });
    return NextResponse.json({ error: "Invalid webhook signature" }, { status: 400 });
  }

  if (parsed.kind === "ignored") {
    return NextResponse.json({ received: true, ignored: parsed.type });
  }

  const claimId = await claimWebhookEventForRetry({
    provider: "razorpay",
    eventId: parsed.eventId,
    type: parsed.type,
  });
  if (!claimId) return NextResponse.json({ received: true, duplicate: true });

  try {
    await connectDB();
    await applySubscriptionSnapshot(parsed.snapshot);
    await finishWebhookEvent(claimId, "processed");
    return NextResponse.json({ received: true });
  } catch (error) {
    logger.error({ err: error, eventId: parsed.eventId }, "Failed to process Razorpay event");
    recordCount("mediclarity.webhook.failures", 1, {
      "pipeline.step": "razorpay_webhook",
      "error.type": "processing",
    });
    await finishWebhookEvent(claimId, "failed", error);
    return NextResponse.json({ error: "Webhook processing failed" }, { status: 500 });
  }
}
