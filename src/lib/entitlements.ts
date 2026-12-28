import { logger } from "./logger.ts";
import { serverEnv } from "./env.ts";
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

// Short-TTL in-process cache (Goal 7 perf, production only): entitlements
// are consulted on nearly every gated request; a 15s cache collapses
// repeat DB lookups. subscription-sync invalidates on every applied
// webhook snapshot, so upgrades/downgrades propagate immediately.
// Non-production environments never cache (tests/dev always read fresh).
const CACHE_TTL_MS = 15_000;
const cache = new Map<string, { value: Entitlements; expiresAt: number }>();

export function invalidateEntitlements(userId: string): void {
  cache.delete(userId);
}

export async function getEntitlements(userId: string): Promise<Entitlements> {
  if (!userId) return { ...FREE_ENTITLEMENTS };

  const cacheEnabled = serverEnv.NODE_ENV === "production";
  const hit = cacheEnabled ? cache.get(userId) : undefined;
  if (hit && hit.expiresAt > Date.now()) return { ...hit.value };

  try {
    await connectDB();
    const safeUserId = String(userId);
    const subscription = await Subscription.findOne({ userId: { $eq: safeUserId } }).lean<{
      plan?: BillingPlan;
      status?: string;
      currentPeriodEnd?: Date;
    }>();

    let value: Entitlements;
    if (!subscription?.plan) {
      value = { ...FREE_ENTITLEMENTS };
    } else {
      const periodEnd = subscription.currentPeriodEnd
        ? new Date(subscription.currentPeriodEnd)
        : null;
      // Dunning grace (Goal 6/7): a past_due subscription keeps its paid
      // entitlements until the already-paid period ends; past that it
      // downgrades to free (data stays readable, never deleted).
      const inPaidGrace =
        subscription.status === "past_due" && periodEnd !== null && periodEnd >= new Date();
      if (!ACCESS_STATUSES.has(subscription.status ?? "") && !inPaidGrace) {
        value = { ...FREE_ENTITLEMENTS };
      } else if (periodEnd && periodEnd < new Date()) {
        value = { ...FREE_ENTITLEMENTS };
      } else {
        value = { ...ENTITLEMENTS[subscription.plan] };
      }
    }
    if (cacheEnabled) cache.set(userId, { value, expiresAt: Date.now() + CACHE_TTL_MS });
    return { ...value };
  } catch (error) {
    logger.error({ err: error }, "Entitlement lookup failed; applying the free plan");
    return { ...FREE_ENTITLEMENTS };
  }
}
