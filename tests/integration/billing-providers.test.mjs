// P6 T6.6 -- provider parity, the entitlement matrix, GST invoice details and
// the Razorpay webhook, against a real database. No live provider is called:
// the webhook is a signed recorded fixture.
import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { MongoMemoryServer } from "mongodb-memory-server";
import mongoose from "mongoose";
import { setSession } from "./stubs/clerk-auth.mjs";

const USER_A = "user_billing_a";
const USER_B = "user_billing_b";

let mongod;
let connectDB;
let Subscription;
let ProcessedWebhookEvent;
let BillingProfile;
let applySubscriptionSnapshot;
let getEntitlements;

before(async () => {
  mongod = await MongoMemoryServer.create();
  process.env.MONGO_URI = mongod.getUri("mediclarity_billing");
  process.env.RAZORPAY_WEBHOOK_SECRET = "whsec_billing_test";
  process.env.RAZORPAY_PRO_PLAN_ID_MONTHLY = "plan_pro_monthly";
  ({ default: connectDB } = await import("../../src/lib/db.ts"));
  ({ default: Subscription } = await import("../../src/models/subscription.ts"));
  ({ default: ProcessedWebhookEvent } = await import("../../src/models/processedWebhookEvent.ts"));
  ({ default: BillingProfile } = await import("../../src/models/billingProfile.ts"));
  ({ applySubscriptionSnapshot } = await import("../../src/lib/subscription-sync.ts"));
  ({ getEntitlements } = await import("../../src/lib/entitlements.ts"));
  await connectDB();
  await Subscription.init();
  await ProcessedWebhookEvent.init();
  await BillingProfile.init();
});

after(async () => {
  await mongoose.connection.dropDatabase().catch(() => {});
  await mongoose.disconnect().catch(() => {});
  await mongod?.stop();
});

beforeEach(async () => {
  await Subscription.deleteMany({});
  await ProcessedWebhookEvent.deleteMany({});
  await BillingProfile.deleteMany({});
});

function snapshot(overrides = {}) {
  return {
    userId: USER_A,
    provider: "stripe",
    customerId: "cus_a",
    subscriptionId: "sub_a",
    plan: "pro",
    status: "active",
    currentPeriodEnd: new Date(Date.now() + 86_400_000),
    eventCreated: 10,
    ...overrides,
  };
}

describe("provider-neutral entitlements", () => {
  test("Stripe and Razorpay grant the same plan the same access", async () => {
    await applySubscriptionSnapshot(snapshot({ provider: "stripe" }));
    const viaStripe = await getEntitlements(USER_A);
    await Subscription.deleteMany({});
    await applySubscriptionSnapshot(
      snapshot({ provider: "razorpay", customerId: "cust_a", subscriptionId: "sub_b" }),
    );
    const viaRazorpay = await getEntitlements(USER_A);
    assert.deepEqual(viaRazorpay, viaStripe);
    assert.equal(viaRazorpay.plan, "pro");
  });

  test("cancel, upgrade, downgrade and expiry move the flags as expected", async () => {
    let at = 10;
    const step = async (overrides) => {
      at += 1;
      await applySubscriptionSnapshot(snapshot({ eventCreated: at, ...overrides }));
      return getEntitlements(USER_A);
    };

    let entitlements = await step({ plan: "pro", status: "active" });
    assert.equal(entitlements.trends, true);
    assert.equal(entitlements.api, false);

    // Upgrade: pro -> lab opens the API.
    entitlements = await step({ plan: "lab", status: "active" });
    assert.equal(entitlements.plan, "lab");
    assert.equal(entitlements.api, true);

    // Downgrade: lab -> pro closes it again.
    entitlements = await step({ plan: "pro", status: "active" });
    assert.equal(entitlements.plan, "pro");
    assert.equal(entitlements.api, false);

    // Cancel: back to free.
    entitlements = await step({ status: "canceled" });
    assert.equal(entitlements.plan, "free");
    assert.equal(entitlements.trends, false);

    // An active plan whose period already ended is free too.
    entitlements = await step({
      plan: "pro",
      status: "active",
      currentPeriodEnd: new Date(Date.now() - 1_000),
    });
    assert.equal(entitlements.plan, "free");

    // Trialing is access; past_due keeps access only inside the paid
    // period (dunning grace, Goal 6/7); paused is not access.
    for (const [status, expected] of [
      ["trialing", "pro"],
      ["past_due", "pro"],
      ["paused", "free"],
    ]) {
      await Subscription.deleteMany({});
      await applySubscriptionSnapshot(snapshot({ status, eventCreated: 1 }));
      assert.equal((await getEntitlements(USER_A)).plan, expected, status);
    }
  });
});

describe("GST invoice details", () => {
  test("are per user and validate the GSTIN", async () => {
    const { GET, PUT } = await import("../../src/app/api/billing/profile/route.ts");
    setSession(USER_A);
    const saved = await PUT(
      new Request("http://localhost/api/billing/profile", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          legalName: "Example Diagnostics Pvt Ltd",
          gstin: "22AAAAA0000A1Z5",
          address: { city: "Pune", state: "Maharashtra", postalCode: "411001", country: "IN" },
        }),
      }),
    );
    assert.equal(saved.status, 200);
    const body = await saved.json();
    assert.equal(body.profile.gstin, "22AAAAA0000A1Z5");
    assert.equal(body.profile.address.city, "Pune");

    setSession(USER_B);
    assert.equal((await (await GET()).json()).profile, null);

    setSession(USER_A);
    const invalid = await PUT(
      new Request("http://localhost/api/billing/profile", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ gstin: "NOT-A-GSTIN" }),
      }),
    );
    assert.equal(invalid.status, 400);
  });
});

describe("the Razorpay webhook", () => {
  function signed(body, secret = process.env.RAZORPAY_WEBHOOK_SECRET) {
    return createHmac("sha256", secret).update(body).digest("hex");
  }

  function fixture(currentEnd) {
    return JSON.stringify({
      entity: "event",
      event: "subscription.activated",
      payload: {
        subscription: {
          entity: {
            id: "sub_rzp_1",
            plan_id: "plan_pro_monthly",
            customer_id: "cust_rzp_1",
            status: "active",
            current_end: currentEnd,
            notes: { clerkUserId: USER_A },
          },
        },
      },
      created_at: 1_790_000_100,
    });
  }

  test("applies once, rejects a bad signature, and ignores a replay", async () => {
    const { POST } = await import("../../src/app/api/webhooks/razorpay/route.ts");
    const body = fixture(Math.floor(Date.now() / 1000) + 30 * 86_400);
    const send = (signature, eventId) =>
      POST(
        new Request("http://localhost/api/webhooks/razorpay", {
          method: "POST",
          headers: {
            "x-razorpay-signature": signature,
            "x-razorpay-event-id": eventId,
          },
          body,
        }),
      );

    assert.equal((await send("deadbeef", "evt_bad")).status, 400);
    assert.equal(await Subscription.countDocuments({ userId: USER_A }), 0);

    assert.equal((await send(signed(body), "evt_1")).status, 200);
    const stored = await Subscription.findOne({ userId: USER_A }).lean();
    assert.equal(stored.provider, "razorpay");
    assert.equal(stored.plan, "pro");
    assert.equal(stored.status, "active");

    // A replay is acknowledged and changes nothing.
    const replay = await send(signed(body), "evt_1");
    assert.equal(replay.status, 200);
    assert.equal((await replay.json()).duplicate, true);
    assert.equal(await ProcessedWebhookEvent.countDocuments({}), 1);
  });
});
