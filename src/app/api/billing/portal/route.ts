import { logger } from "@/lib/logger";
import { auth } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";
import connectDB from "@/lib/db";
import { razorpayProvider, stripeProvider } from "@/lib/billing";
import { tenantRepos } from "@/server/repositories";

export async function POST() {
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  try {
    await connectDB();
    const subscription = await tenantRepos(userId).subscriptions.findOne({ userId }).lean<{
      provider?: string;
      stripeCustomerId?: string;
      razorpayCustomerId?: string;
    }>();
    const provider = subscription?.provider === "razorpay" ? razorpayProvider : stripeProvider;
    const customerId =
      provider.id === "razorpay"
        ? subscription?.razorpayCustomerId
        : subscription?.stripeCustomerId;
    if (!customerId) {
      return NextResponse.json(
        { error: "No billing account exists for this user" },
        { status: 404 },
      );
    }

    const portal = await provider.createPortal({ userId, customerId });
    return NextResponse.json(portal);
  } catch (error) {
    logger.error({ err: error }, "Unable to create a billing portal session");
    return NextResponse.json({ error: "Billing is temporarily unavailable" }, { status: 503 });
  }
}
