// T2.13 -- webhook idempotency and ordering against a real database.
import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { MongoMemoryServer } from "mongodb-memory-server";
import mongoose from "mongoose";

const USER = "user_webhook";

let mongod;
let connectDB;
let Subscription;
let ProcessedWebhookEvent;
let claimWebhookEvent;
let claimWebhookEventForRetry;
let finishWebhookEvent;
let applySubscriptionSnapshot;
let reconcileBilling;
let handleStripeEvent;

before(async () => {
  mongod = await MongoMemoryServer.create();
  process.env.MONGO_URI = mongod.getUri("mediclarity_webhooks");
  process.env.STRIPE_PRO_PRICE_ID = "price_pro";
  process.env.STRIPE_LAB_PRICE_ID = "price_lab";
  ({ default: connectDB } = await import("../../src/lib/db.ts"));
  ({ default: Subscription } = await import("../../src/models/subscription.ts"));
  ({ default: ProcessedWebhookEvent } = await import("../../src/models/processedWebhookEvent.ts"));
  ({ claimWebhookEvent, claimWebhookEventForRetry, finishWebhookEvent } =
    await import("../../src/lib/webhook-events.ts"));
  ({ applySubscriptionSnapshot, reconcileBilling } =
    await import("../../src/lib/subscription-sync.ts"));
  ({ handleStripeEvent } = await import("../../src/lib/stripe-events.ts"));
  await connectDB();
  // Idempotency is the unique index; wait for it instead of racing the build.
  await ProcessedWebhookEvent.init();
  await Subscription.init();
});

after(async () => {
  await mongoose.connection.dropDatabase().catch(() => {});
  await mongoose.disconnect().catch(() => {});
  await mongod?.stop();
});

beforeEach(async () => {
  await Subscription.deleteMany({});
  await ProcessedWebhookEvent.deleteMany({});
});

function stripeSubscription(overrides = {}) {
  return {
    id: "sub_1",
    customer: "cus_1",
    status: "active",
    cancel_at_period_end: false,
    metadata: { clerkUserId: USER },
    items: { data: [{ price: { id: "price_pro" }, current_period_end: 1798761600 }] },
    ...overrides,
  };
}

function stripeEvent(overrides = {}) {
  return {
    id: "evt_1",
    type: "customer.subscription.updated",
    created: 200,
    data: { object: stripeSubscription() },
    ...overrides,
  };
}

function deps(overrides = {}) {
  return {
    retrieveSubscription: async () => stripeSubscription(),
    apply: applySubscriptionSnapshot,
    claim: claimWebhookEventForRetry,
    finish: finishWebhookEvent,
    ...overrides,
  };
}

describe("webhook event claims", () => {
  test("a duplicate delivery is not claimed twice", async () => {
    const input = { provider: "stripe", eventId: "evt_dup", type: "x", created: 1 };
    const first = await claimWebhookEvent(input);
    assert.ok(first);
    assert.equal(await claimWebhookEvent(input), null);
    // Processed events never retry; failed ones do.
    await finishWebhookEvent(first, "processed");
    assert.equal(await claimWebhookEventForRetry(input), null);
  });

  test("a failed event can be retried, and only once", async () => {
    const input = { provider: "stripe", eventId: "evt_retry", type: "x", created: 1 };
    const first = await claimWebhookEvent(input);
    await finishWebhookEvent(first, "failed", new Error("boom"));
    const retry = await claimWebhookEventForRetry(input);
    assert.ok(retry);
    assert.equal(await claimWebhookEventForRetry(input), null);
  });
});

describe("subscription ordering", () => {
  test("an older event never overwrites a newer one", async () => {
    const base = {
      userId: USER,
      provider: "stripe",
      customerId: "cus_1",
      subscriptionId: "sub_1",
      plan: "pro",
      status: "active",
      eventCreated: 200,
    };
    assert.equal(await applySubscriptionSnapshot(base), "applied");
    assert.equal(
      await applySubscriptionSnapshot({
        ...base,
        status: "canceled",
        plan: "free",
        eventCreated: 100,
      }),
      "stale",
    );
    const stored = await Subscription.findOne({ userId: USER }).lean();
    assert.equal(stored.plan, "pro");
    assert.equal(stored.status, "active");
    assert.equal(stored.lastEventCreated, 200);

    // A newer event does apply.
    assert.equal(
      await applySubscriptionSnapshot({
        ...base,
        status: "canceled",
        plan: "free",
        eventCreated: 300,
      }),
      "applied",
    );
    assert.equal((await Subscription.findOne({ userId: USER }).lean()).plan, "free");
  });

  test("a late deleted event cannot downgrade a paying user", async () => {
    const deleted = stripeEvent({
      id: "evt_deleted",
      type: "customer.subscription.deleted",
      created: 100,
      data: { object: stripeSubscription({ status: "canceled" }) },
    });
    const updated = stripeEvent({ id: "evt_updated", created: 200 });
    // The newer update is delivered first.
    assert.equal(await handleStripeEvent(updated, deps()), "processed");
    assert.equal(
      await handleStripeEvent(
        deleted,
        deps({
          retrieveSubscription: async () => {
            throw new Error("deleted");
          },
        }),
      ),
      "processed",
    );
    const stored = await Subscription.findOne({ userId: USER }).lean();
    assert.equal(stored.status, "active");
    assert.equal(stored.plan, "pro");
  });

  test("a duplicate event runs the handler once", async () => {
    let applied = 0;
    const counting = deps({
      apply: async (snapshot) => {
        applied += 1;
        return applySubscriptionSnapshot(snapshot);
      },
    });
    assert.equal(await handleStripeEvent(stripeEvent(), counting), "processed");
    assert.equal(await handleStripeEvent(stripeEvent(), counting), "duplicate");
    assert.equal(applied, 1);
  });

  test("a one-time credit purchase grants once", async () => {
    const grants = [];
    const event = {
      id: "evt_credits",
      type: "checkout.session.completed",
      created: 300,
      data: {
        object: {
          mode: "payment",
          payment_status: "paid",
          id: "cs_1",
          subscription: null,
          client_reference_id: USER,
          metadata: { kind: "credits", credits: "10", clerkUserId: USER },
        },
      },
    };
    const creditDeps = deps({
      grantCredits: async (input) => {
        grants.push(input);
      },
    });
    assert.equal(await handleStripeEvent(event, creditDeps), "processed");
    assert.equal(await handleStripeEvent(event, creditDeps), "duplicate");
    assert.deepEqual(grants, [
      { userId: USER, amount: 10, idempotencyKey: "stripe:cs_1", reason: "credit pack" },
    ]);

    // Unpaid async checkout sessions must not grant credits.
    const unpaidEvent = {
      id: "evt_credits_unpaid",
      type: "checkout.session.completed",
      created: 301,
      data: {
        object: {
          mode: "payment",
          payment_status: "unpaid",
          id: "cs_unpaid",
          subscription: null,
          client_reference_id: USER,
          metadata: { kind: "credits", credits: "10", clerkUserId: USER },
        },
      },
    };
    await handleStripeEvent(unpaidEvent, creditDeps);
    assert.equal(grants.length, 1);
  });

  test("reconciliation downgrades a local active the provider no longer lists", async () => {
    await applySubscriptionSnapshot({
      userId: "user_ghost",
      provider: "stripe",
      customerId: "cus_ghost",
      subscriptionId: "sub_ghost",
      plan: "pro",
      status: "active",
      eventCreated: 50,
    });
    const result = await reconcileBilling({
      snapshots: [
        {
          userId: USER,
          provider: "stripe",
          customerId: "cus_1",
          subscriptionId: "sub_1",
          plan: "pro",
          status: "active",
          eventCreated: 200,
        },
      ],
      localActive: [
        { userId: USER, eventCreated: 100 },
        { userId: "user_ghost", eventCreated: 50 },
      ],
    });
    assert.equal(result.applied, 1);
    assert.equal(result.repaired, 1);
    assert.equal((await Subscription.findOne({ userId: "user_ghost" }).lean()).plan, "free");
  });
});

describe("the webhook route", () => {
  test("a request without a signature is rejected before any provider call", async () => {
    const { POST } = await import("../../src/app/api/webhooks/stripe/route.ts");
    const response = await POST(
      new Request("http://localhost/api/webhooks/stripe", { method: "POST", body: "{}" }),
    );
    assert.equal(response.status, 400);
  });
});
