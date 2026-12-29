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
import { recordInvoice } from "@/lib/invoices";
import { systemRepos } from "@/server/repositories";
import type { RazorpayInvoiceEntity } from "@/lib/billing/types";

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

  let claimId: string | null = null;
  try {
    await connectDB();
    claimId = await claimWebhookEventForRetry({
      provider: "razorpay",
      eventId: parsed.eventId,
      type: parsed.type,
    });
    if (!claimId) return NextResponse.json({ received: true, duplicate: true });
    const recordRazorpayInvoice = async (invoice: RazorpayInvoiceEntity, userId: string) => {
      await recordInvoice({
        userId,
        provider: "razorpay",
        providerInvoiceId: invoice.id,
        number: invoice.invoice_number ?? undefined,
        status: invoice.status ?? "unknown",
        amountMinor: invoice.amount ?? 0,
        currency: invoice.currency ?? "INR",
        hostedUrl: invoice.short_url ?? undefined,
        subscriptionId: invoice.subscription_id ?? undefined,
        issuedAt: invoice.created_at ? new Date(invoice.created_at * 1000) : undefined,
      });
    };
    if (parsed.kind === "snapshot") {
      await applySubscriptionSnapshot(parsed.snapshot);
      if (parsed.invoice) {
        await recordRazorpayInvoice(parsed.invoice, parsed.snapshot.userId);
      }
    } else {
      // Invoice-only delivery: attribute via the Razorpay subscription id.
      const sub = parsed.invoice.subscription_id
        ? await systemRepos.billingWebhooks
            .findSubscriptionByRazorpayId(parsed.invoice.subscription_id)
            .select({ userId: 1 })
            .lean()
        : null;
      if (sub?.userId) {
        await recordRazorpayInvoice(parsed.invoice, sub.userId);
      } else {
        // Subscription not seen yet (out-of-order delivery): fail so the
        // provider retries after the subscription event lands, instead
        // of silently dropping the invoice as "processed" (m-7). Events
        // older than 7 days can never resolve (erased subscription) and
        // are acknowledged to bound the poison pill.
        const ageMs = parsed.invoice.created_at ? Date.now() - parsed.invoice.created_at * 1000 : 0;
        if (ageMs > 7 * 86400000) {
          logger.warn(
            { invoiceId: parsed.invoice.id },
            "Razorpay invoice for unknown subscription dropped after retry window",
          );
        } else {
          throw new Error("Razorpay invoice subscription not yet known");
        }
      }
    }
    await finishWebhookEvent(claimId, "processed");
    return NextResponse.json({ received: true });
  } catch (error) {
    logger.error({ err: error, eventId: parsed.eventId }, "Failed to process Razorpay event");
    recordCount("mediclarity.webhook.failures", 1, {
      "pipeline.step": "razorpay_webhook",
      "error.type": "processing",
    });
    if (claimId) await finishWebhookEvent(claimId, "failed", error);
    return NextResponse.json({ error: "Webhook processing failed" }, { status: 500 });
  }
}
