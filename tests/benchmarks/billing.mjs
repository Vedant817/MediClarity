// Billing benchmark: last-write-wins vs the monotonic subscription guard.
//
//   node --import ./tests/integration/register.mjs --experimental-strip-types \
//     tests/benchmarks/billing.mjs
//
// All 24 delivery orders of 4 subscription events are replayed twice against a
// real (in-memory) database: writing the fields blindly (last write wins) and
// applying through applySubscriptionSnapshot. The metric is how often the
// final stored state differs from the newest event.

import { MongoMemoryServer } from "mongodb-memory-server";
import mongoose from "mongoose";

const mongod = await MongoMemoryServer.create();
process.env.MONGO_URI = mongod.getUri("mediclarity_billing_bench");
const { default: connectDB } = await import("../../src/lib/db.ts");
const { default: Subscription } = await import("../../src/models/subscription.ts");
const { applySubscriptionSnapshot } = await import("../../src/lib/subscription-sync.ts");
await connectDB();
await Subscription.init();

const events = [
  { plan: "pro", status: "active", eventCreated: 1 },
  { plan: "pro", status: "canceled", eventCreated: 2 },
  { plan: "lab", status: "active", eventCreated: 3 },
  { plan: "pro", status: "trialing", eventCreated: 4 },
];
const newest = events[events.length - 1];

function permutations(items) {
  if (items.length <= 1) return [items];
  return items.flatMap((item, index) =>
    permutations([...items.slice(0, index), ...items.slice(index + 1)]).map((rest) => [
      item,
      ...rest,
    ]),
  );
}

let lastWriteWrong = 0;
let monotonicWrong = 0;
let orders = 0;
for (const order of permutations(events)) {
  orders += 1;
  const user = `user_billing_${orders}`;

  // Policy A: last write wins.
  for (const event of order) {
    await Subscription.updateOne(
      { userId: user },
      { $set: { plan: event.plan, status: event.status } },
      { upsert: true },
    );
  }
  const lastWrite = await Subscription.findOne({ userId: user }).lean();
  if (lastWrite.plan !== newest.plan || lastWrite.status !== newest.status) lastWriteWrong += 1;

  // Policy B: the shipped monotonic guard.
  await Subscription.deleteOne({ userId: user });
  for (const event of order) {
    await applySubscriptionSnapshot({
      userId: user,
      provider: "stripe",
      customerId: `cus_${user}`,
      subscriptionId: `sub_${user}`,
      plan: event.plan,
      status: event.status,
      eventCreated: event.eventCreated,
    });
  }
  const monotonic = await Subscription.findOne({ userId: user }).lean();
  if (monotonic.plan !== newest.plan || monotonic.status !== newest.status) monotonicWrong += 1;
}

console.table([
  {
    policy: "last write wins",
    orders,
    "final state wrong": `${lastWriteWrong}/${orders}`,
    decision: "DISCARD",
  },
  {
    policy: "monotonic event guard",
    orders,
    "final state wrong": `${monotonicWrong}/${orders}`,
    decision: "KEEP",
  },
]);

await mongoose.disconnect();
await mongod.stop();
