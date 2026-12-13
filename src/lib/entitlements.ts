import { logger } from "./logger.ts";
import connectDB from "@/lib/db";
import Subscription, { type BillingPlan } from "@/models/subscription";
import { PRODUCT_CATALOG } from "@/config/product";

export type Entitlements = {
  plan: BillingPlan;
  maxReportsPerMonth: number | null;
  trends: boolean;
  share: boolean;
  /** The printable doctor packet is a Pro presentation surface (T6.2). */
  packet: boolean;
  medications: boolean;
  education: boolean;
  triage: boolean;
  api: boolean;
};

const FREE_ENTITLEMENTS: Entitlements = {
  plan: "free",
  maxReportsPerMonth: PRODUCT_CATALOG.free.maxReportsPerMonth,
  trends: false,
  share: false,
  packet: false,
  medications: false,
  education: false,
  triage: false,
  api: false,
};

const ENTITLEMENTS: Record<BillingPlan, Entitlements> = {
  free: FREE_ENTITLEMENTS,
  pro: {
    plan: "pro",
    maxReportsPerMonth: PRODUCT_CATALOG.pro.maxReportsPerMonth,
    trends: true,
    share: true,
    packet: true,
    medications: true,
    education: true,
    triage: true,
    api: false,
  },
  lab: {
    plan: "lab",
    maxReportsPerMonth: PRODUCT_CATALOG.lab.maxReportsPerMonth,
    trends: true,
    share: true,
    packet: true,
    medications: true,
    education: true,
    triage: true,
    api: true,
  },
};

const ACCESS_STATUSES = new Set(["active", "trialing"]);

export async function getEntitlements(userId: string): Promise<Entitlements> {
  if (!userId) return { ...FREE_ENTITLEMENTS };

  try {
    await connectDB();
    const subscription = await Subscription.findOne({ userId }).lean<{
      plan?: BillingPlan;
      status?: string;
      currentPeriodEnd?: Date;
    }>();

    if (!subscription?.plan) {
      return { ...FREE_ENTITLEMENTS };
    }
    const periodEnd = subscription.currentPeriodEnd
      ? new Date(subscription.currentPeriodEnd)
      : null;
    // Dunning grace (Goal 6/7): a past_due subscription keeps its paid
    // entitlements until the already-paid period ends; past that it
    // downgrades to free (data stays readable, never deleted).
    const inPaidGrace =
      subscription.status === "past_due" && periodEnd !== null && periodEnd >= new Date();
    if (!ACCESS_STATUSES.has(subscription.status ?? "") && !inPaidGrace) {
      return { ...FREE_ENTITLEMENTS };
    }
    if (periodEnd && periodEnd < new Date()) {
      return { ...FREE_ENTITLEMENTS };
    }
    return { ...ENTITLEMENTS[subscription.plan] };
  } catch (error) {
    logger.error({ err: error }, "Entitlement lookup failed; applying the free plan");
    return { ...FREE_ENTITLEMENTS };
  }
}
