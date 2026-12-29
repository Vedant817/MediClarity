// P6 T6.6 -- Razorpay provider: signature verification and entity mapping,
// driven by a recorded webhook fixture (no live keys, no network).
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import {
  planForRazorpayPlanId,
  razorpayPlanId,
  razorpayStatus,
  snapshotFromRazorpayEntity,
  verifyRazorpaySignature,
} from "../src/lib/billing/razorpay.ts";

// Recorded shape of a `subscription.activated` delivery.
const fixture = {
  entity: "event",
  account_id: "acc_test",
  event: "subscription.activated",
  contains: ["subscription"],
  payload: {
    subscription: {
      entity: {
        id: "sub_TEST123",
        entity: "subscription",
        plan_id: "plan_pro_monthly",
        customer_id: "cust_TEST123",
        status: "active",
        quantity: 1,
        notes: { clerkUserId: "user_123", plan: "pro" },
        current_start: 1_790_000_000,
        current_end: 1_792_592_000,
        total_count: 120,
        paid_count: 0,
        payment_method: "upi",
        short_url: "https://rzp.io/i/test",
        created_at: 1_790_000_000,
      },
    },
  },
  created_at: 1_790_000_100,
};

const entity = fixture.payload.subscription.entity;

test("the webhook signature is HMAC-SHA256 over the raw body", () => {
  const secret = "whsec_test_secret";
  const body = JSON.stringify(fixture);
  const signature = createHmac("sha256", secret).update(body).digest("hex");
  assert.equal(verifyRazorpaySignature(body, signature, secret), true);
  assert.equal(verifyRazorpaySignature(body, signature, "another_secret"), false);
  assert.equal(verifyRazorpaySignature(`${body} `, signature, secret), false);
  assert.equal(verifyRazorpaySignature(body, null, secret), false);
  assert.equal(verifyRazorpaySignature(body, "not-hex", secret), false);
});

test("subscription states map conservatively", () => {
  assert.equal(razorpayStatus("active"), "active");
  // "authenticated" only authorizes a mandate before the first charge settles,
  // so it must not grant paid entitlements yet.
  assert.equal(razorpayStatus("authenticated"), "incomplete");
  assert.equal(razorpayStatus("halted"), "past_due");
  assert.equal(razorpayStatus("paused"), "paused");
  for (const ended of ["cancelled", "completed", "expired"]) {
    assert.equal(razorpayStatus(ended), "canceled");
  }
  assert.equal(razorpayStatus("something-new"), "inactive");
});

test("a plan id maps to a plan, and an unknown one is free", () => {
  process.env.RAZORPAY_PRO_PLAN_ID_MONTHLY = "plan_pro_monthly";
  process.env.RAZORPAY_LAB_PLAN_ID_ANNUAL = "plan_lab_annual";
  assert.equal(planForRazorpayPlanId("plan_pro_monthly"), "pro");
  assert.equal(planForRazorpayPlanId("plan_lab_annual"), "lab");
  assert.equal(planForRazorpayPlanId("plan_unknown"), "free");
  assert.equal(planForRazorpayPlanId(null), "free");
  assert.equal(razorpayPlanId("pro", "month"), "plan_pro_monthly");
  assert.equal(razorpayPlanId("pro", "year"), null);
});

test("the entity becomes a provider-neutral snapshot", () => {
  process.env.RAZORPAY_PRO_PLAN_ID_MONTHLY = "plan_pro_monthly";
  const snapshot = snapshotFromRazorpayEntity(entity, fixture.created_at);
  assert.ok(snapshot);
  assert.equal(snapshot.userId, "user_123");
  assert.equal(snapshot.provider, "razorpay");
  assert.equal(snapshot.plan, "pro");
  assert.equal(snapshot.status, "active");
  assert.equal(snapshot.subscriptionId, "sub_TEST123");
  assert.equal(snapshot.customerId, "cust_TEST123");
  assert.equal(snapshot.eventCreated, fixture.created_at);
  assert.equal(snapshot.currentPeriodEnd.toISOString(), "2026-10-21T14:13:20.000Z");
});

test("an unattributable or unknown-plan entity grants nothing", () => {
  process.env.RAZORPAY_PRO_PLAN_ID_MONTHLY = "plan_pro_monthly";
  assert.equal(snapshotFromRazorpayEntity({ ...entity, notes: {} }, 1), null);
  assert.equal(snapshotFromRazorpayEntity({ ...entity, plan_id: "plan_unknown" }, 1), null);
  assert.equal(snapshotFromRazorpayEntity({ ...entity, id: undefined }, 1), null);
});

test("checkout payment signatures are verified against the key secret", async () => {
  const { verifyPaymentSignature } = await import("../src/lib/billing/razorpay.ts");
  process.env.RAZORPAY_KEY_SECRET = "rzp_test_secret";
  const orderId = "order_TEST123";
  const paymentId = "pay_TEST123";
  const signature = createHmac("sha256", "rzp_test_secret")
    .update(`${orderId}|${paymentId}`)
    .digest("hex");
  assert.equal(verifyPaymentSignature({ orderId, paymentId, signature }), true);
  assert.equal(verifyPaymentSignature({ orderId, paymentId, signature: "00" }), false);
  assert.equal(verifyPaymentSignature({ orderId: "order_other", paymentId, signature }), false);
});

test("createCheckout blocks any active or trialing subscription with BillingConflict", () => {
  const src = readFileSync(new URL("../src/lib/billing/razorpay.ts", import.meta.url), "utf8");
  assert.match(src, /import\s*\{[\s\S]*BillingConflict[\s\S]*\}\s*from "\.\/types\.ts"/);
  assert.match(src, /existing && \["active", "trialing"\]\.includes\(existing\.status\)/);
  assert.match(src, /throw new BillingConflict\(/);
});
