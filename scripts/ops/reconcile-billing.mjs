// T2.13 - daily billing reconciliation.
//
//   node --experimental-strip-types scripts/ops/reconcile-billing.mjs
//
// Lists the provider's subscriptions, applies each as an authoritative
// snapshot (monotonic, so it cannot lose to an older webhook), and downgrades
// a local active subscription the provider no longer lists. Prints a report.
import mongoose from "mongoose";
import connectDB from "../../src/lib/db.ts";
import { loadDotEnvIntoProcess } from "../../src/lib/dotenv.ts";
import { serverEnv } from "../../src/lib/env.ts";
import { getStripe } from "../../src/lib/stripe.ts";
import { snapshotFromStripeSubscription } from "../../src/lib/stripe-events.ts";
import { applySubscriptionSnapshot, reconcileBilling } from "../../src/lib/subscription-sync.ts";
import Subscription from "../../src/models/subscription.ts";

loadDotEnvIntoProcess();
if (!serverEnv.STRIPE_SECRET_KEY) {
  console.error("STRIPE_SECRET_KEY is not configured; nothing to reconcile.");
  process.exit(1);
}

const now = Math.floor(Date.now() / 1000);
const snapshots = [];
for await (const subscription of getStripe().subscriptions.list({ status: "all", limit: 100 })) {
  if (!["active", "trialing", "past_due"].includes(subscription.status)) continue;
  try {
    snapshots.push(snapshotFromStripeSubscription(subscription, now));
  } catch (error) {
    console.warn(`skipping ${subscription.id}: ${error.message}`);
  }
}

await connectDB();
const localActive = await Subscription.find({
  provider: "stripe",
  status: { $in: ["active", "trialing", "past_due"] },
})
  .select({ userId: 1, lastEventCreated: 1 })
  .lean();

const result = await reconcileBilling({
  snapshots,
  localActive: localActive.map((row) => ({
    userId: row.userId,
    eventCreated: row.lastEventCreated ?? 0,
  })),
  apply: applySubscriptionSnapshot,
});

console.log(
  `remote=${snapshots.length} local_active=${localActive.length} applied=${result.applied} stale=${result.stale} repaired=${result.repaired}`,
);
await mongoose.disconnect();
