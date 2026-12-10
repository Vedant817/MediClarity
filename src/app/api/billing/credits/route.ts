import { auth } from "@clerk/nextjs/server";
import { z } from "zod";
import { getAppUrl } from "@/lib/app-url";
import { createCreditOrder } from "@/lib/billing/razorpay";
import { creditBalance } from "@/lib/credits";
import connectDB from "@/lib/db";
import { getStripe } from "@/lib/stripe";
import { CREDIT_PACKS, creditPackById } from "@/config/product";

const checkoutSchema = z.object({
  packId: z.string().min(1),
  currency: z.enum(["USD", "INR"]).default("USD"),
});

export async function GET() {
  const { userId } = await auth();
  if (!userId) return Response.json({ error: "Unauthorized" }, { status: 401 });
  return Response.json({
    balance: await creditBalance(userId),
    packs: CREDIT_PACKS.map((pack) => ({
      id: pack.id,
      credits: pack.credits,
      prices: pack.prices,
    })),
  });
}

/**
 * Starts a one-time credit purchase. USD goes through Stripe Checkout
 * (`mode: payment`) and returns a URL; INR creates a Razorpay order that the
 * browser Checkout completes, then verifies at /api/billing/credits/verify.
 */
export async function POST(request: Request) {
  const { userId } = await auth();
  if (!userId) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const parsed = checkoutSchema.safeParse(await request.json().catch(() => null));
  const pack = parsed.success ? creditPackById(parsed.data.packId) : null;
  if (!parsed.success || !pack) return Response.json({ error: "Unknown pack" }, { status: 400 });
  const currency = parsed.data.currency;

  try {
    if (currency === "USD") {
      const appUrl = getAppUrl();
      const session = await getStripe().checkout.sessions.create({
        mode: "payment",
        line_items: [
          {
            price_data: {
              currency: "usd",
              unit_amount: pack.prices.USD,
              product_data: { name: `${pack.credits} report credits` },
            },
            quantity: 1,
          },
        ],
        success_url: `${appUrl}/dashboard/settings?credits=success`,
        cancel_url: `${appUrl}/dashboard/settings?credits=cancelled`,
        client_reference_id: userId,
        metadata: {
          kind: "credits",
          credits: String(pack.credits),
          packId: pack.id,
          clerkUserId: userId,
        },
      });
      if (!session.url) throw new Error("Stripe did not return a Checkout URL");
      return Response.json({ url: session.url, provider: "stripe" });
    }

    await connectDB();
    const order = await createCreditOrder({
      userId,
      amountInPaise: pack.prices.INR,
      credits: pack.credits,
      packId: pack.id,
    });
    return Response.json({
      provider: "razorpay",
      orderId: order.orderId,
      keyId: order.keyId,
      amount: pack.prices.INR,
      currency: "INR",
      credits: pack.credits,
    });
  } catch {
    return Response.json({ error: "Credits are temporarily unavailable" }, { status: 503 });
  }
}
