// T2.13: one monotonic apply path for every billing webhook.
//
// Providers deliver webhooks out of order (a `deleted` can arrive before an
// older `updated`). The entitlement therefore comes from a provider snapshot,
// and a snapshot whose event timestamp is older than the last applied one is
// discarded. Upserts are keyed on userId, so replaying the same event is
// harmless on top of the webhook event claim.

import { invalidateEntitlements } from "./entitlements.ts";
import Subscription, { type BillingPlan } from "@/models/subscription";

export type BillingProvider = "stripe" | "razorpay";

export type SubscriptionSnapshot = {
  userId: string;
  provider: BillingProvider;
  customerId: string;
  subscriptionId: string;
  plan: BillingPlan;
  status: string;
  currentPeriodEnd?: Date;
  cancelAtPeriodEnd?: boolean;
  /** Provider event time in seconds; older events never overwrite newer. */
  eventCreated: number;
};

export type ApplyResult = "applied" | "stale";

function providerFields(snapshot: SubscriptionSnapshot) {
  const ids =
    snapshot.provider === "stripe"
      ? { stripeCustomerId: snapshot.customerId, stripeSubscriptionId: snapshot.subscriptionId }
      : {
          razorpayCustomerId: snapshot.customerId,
          razorpaySubscriptionId: snapshot.subscriptionId,
        };
  return {
    provider: snapshot.provider,
    ...ids,
    plan: snapshot.plan,
    status: snapshot.status,
    currentPeriodEnd: snapshot.currentPeriodEnd,
    cancelAtPeriodEnd: snapshot.cancelAtPeriodEnd ?? false,
  };
}

export async function applySubscriptionSnapshot(
  snapshot: SubscriptionSnapshot,
): Promise<ApplyResult> {
  // Erasure guard (SysDesign M-2): a webhook arriving after account
  // deletion must not resurrect the erased user's subscription row.
  const { isUserErased } = await import("./account-deletion.ts");
  if (await isUserErased(snapshot.userId)) return "stale";
  const result = await Subscription.updateOne(
    {
      userId: snapshot.userId,
      $or: [
        { lastEventCreated: { $exists: false } },
        { lastEventCreated: { $lte: snapshot.eventCreated } },
      ],
    },
    { $set: providerFields(snapshot), $max: { lastEventCreated: snapshot.eventCreated } },
  );
  if (result.matchedCount > 0) {
    invalidateEntitlements(snapshot.userId);
    return "applied";
  }

  // No document matched: either a newer event already won, or this is the
  // first subscription for the user.
  if (await Subscription.exists({ userId: snapshot.userId })) return "stale";
  try {
    await Subscription.create({
      userId: snapshot.userId,
      ...providerFields(snapshot),
      lastEventCreated: snapshot.eventCreated,
    });
    invalidateEntitlements(snapshot.userId);
    return "applied";
  } catch (error) {
    // A concurrent writer created the row first; it carries a newer or equal
    // event, so this delivery is stale.
    if ((error as { code?: number }).code === 11000) return "stale";
    throw error;
  }
}

/**
 * Reconcile the local entitlements against the provider's authoritative list:
 * every remote snapshot is applied, and a local active subscription the
 * provider no longer lists is downgraded. Returns counts for the report.
 */
export async function reconcileBilling(input: {
  snapshots: SubscriptionSnapshot[];
  localActive: Array<{ userId: string; eventCreated: number }>;
  apply?: (snapshot: SubscriptionSnapshot) => Promise<ApplyResult>;
}): Promise<{ applied: number; stale: number; repaired: number }> {
  const apply = input.apply ?? applySubscriptionSnapshot;
  const result = { applied: 0, stale: 0, repaired: 0 };
  const remoteUsers = new Set(input.snapshots.map((snapshot) => snapshot.userId));
  for (const snapshot of input.snapshots) {
    const outcome = await apply(snapshot);
    result[outcome] += 1;
  }
  for (const local of input.localActive) {
    if (remoteUsers.has(local.userId)) continue;
    const outcome = await apply({
      userId: local.userId,
      provider: "stripe",
      customerId: "",
      subscriptionId: "",
      plan: "free",
      status: "canceled",
      eventCreated: local.eventCreated,
    });
    if (outcome === "applied") result.repaired += 1;
    else result.stale += 1;
  }
  return result;
}
