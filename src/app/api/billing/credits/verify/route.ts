import { auth } from "@clerk/nextjs/server";
import { z } from "zod";
import { CREDIT_PACKS } from "@/config/product";
import { fetchCreditOrder, verifyPaymentSignature } from "@/lib/billing/razorpay";
import { grantCredits } from "@/lib/credits";
import { logger } from "@/lib/logger";

const verifySchema = z.object({
  razorpay_order_id: z.string().min(1),
  razorpay_payment_id: z.string().min(1),
  razorpay_signature: z.string().min(1),
});

/**
 * Completes an INR credit purchase after Razorpay Checkout. The order is read
 * back from Razorpay (never trusted from the client), its signature, status,
 * currency, and pack price are verified, and the grant is idempotent per payment id.
 */
export async function POST(request: Request) {
  const { userId } = await auth();
  if (!userId) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const parsed = verifySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "Invalid payment" }, { status: 400 });

  try {
    const order = await fetchCreditOrder(parsed.data.razorpay_order_id);
    if (!order) return Response.json({ error: "Unknown order" }, { status: 404 });
    if (order.notes.clerkUserId !== userId) {
      return Response.json({ error: "Unknown order" }, { status: 404 });
    }
    if (
      !verifyPaymentSignature({
        orderId: parsed.data.razorpay_order_id,
        paymentId: parsed.data.razorpay_payment_id,
        signature: parsed.data.razorpay_signature,
      })
    ) {
      return Response.json({ error: "Invalid payment signature" }, { status: 400 });
    }
    if (order.status !== "paid") {
      return Response.json({ error: "Payment has not settled yet" }, { status: 409 });
    }
    const pack = CREDIT_PACKS.find((p) => p.id === order.notes.packId);
    const credits = Number(order.notes.credits);
    if (
      !pack ||
      order.currency !== "INR" ||
      order.amount !== pack.prices.INR ||
      !Number.isInteger(credits) ||
      credits !== pack.credits
    ) {
      return Response.json(
        { error: "Order details do not match a valid credit pack" },
        { status: 400 },
      );
    }
    const granted = await grantCredits({
      userId,
      amount: credits,
      idempotencyKey: `razorpay:${parsed.data.razorpay_payment_id}`,
      reason: "credit pack",
    });
    return Response.json({ balance: granted?.balance ?? null });
  } catch (err) {
    logger.error(
      { errName: err instanceof Error ? err.name : "unknown" },
      "Razorpay credit verify failed",
    );
    return Response.json({ error: "Credits are temporarily unavailable" }, { status: 503 });
  }
}
