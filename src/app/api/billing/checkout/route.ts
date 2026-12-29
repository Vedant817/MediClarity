import { logger } from "@/lib/logger";
import { auth } from "@clerk/nextjs/server";
import { track } from "@/lib/analytics";
import { NextResponse } from "next/server";
import { z } from "zod";
import connectDB from "@/lib/db";
import { BillingConflict, providerFor, ProviderUnsupported } from "@/lib/billing";
import { primaryEmailOf } from "@/lib/clerk-email";
import { tenantRepos } from "@/server/repositories";

const CheckoutRequest = z.object({
  plan: z.enum(["pro", "lab"]),
  currency: z.enum(["USD", "INR"]).default("USD"),
  interval: z.enum(["month", "year"]).default("month"),
});

export async function POST(request: Request) {
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const parsed = CheckoutRequest.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "Plan must be pro or lab" }, { status: 400 });
  }
  const { plan, currency, interval } = parsed.data;

  try {
    await connectDB();
    const provider = providerFor(currency);
    const existing = await tenantRepos(userId).subscriptions.findOne({ userId });
    if (existing && (existing.status === "active" || existing.status === "trialing")) {
      throw new BillingConflict(
        "An active plan already exists. Manage it from the billing portal.",
      );
    }
    const customerId =
      provider.id === "stripe"
        ? ((existing?.stripeCustomerId as string | undefined) ?? null)
        : ((existing?.razorpayCustomerId as string | undefined) ?? null);
    const email =
      provider.id === "razorpay" ? await primaryEmailOf(userId).catch(() => null) : null;

    const checkout = await provider.createCheckout({
      userId,
      plan,
      currency,
      interval,
      customerId,
      email,
    });

    // P6 T6.2: the conversion funnel, server-side and PHI-free.
    void track("checkout_started", { plan }, { distinctId: userId });
    return NextResponse.json({ url: checkout.url, provider: checkout.provider });
  } catch (error) {
    if (error instanceof BillingConflict) {
      return NextResponse.json({ error: error.message }, { status: 409 });
    }
    if (error instanceof ProviderUnsupported) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    logger.error({ err: error }, "Unable to create a checkout session");
    return NextResponse.json({ error: "Billing is temporarily unavailable" }, { status: 503 });
  }
}
