// Goal 6/7: live provider keys are refused unless ALLOW_LIVE_BILLING=true
// (test mode only until HA-010 supplies live keys).
import assert from "node:assert/strict";
import { test } from "node:test";

process.env.ALLOW_LIVE_BILLING = "";
const { assertBillingTestMode, ProviderUnsupported } = await import("../src/lib/billing/types.ts");

test("live keys refused in test mode, test keys pass", () => {
  assert.throws(() => assertBillingTestMode("rzp_live_abc", "Razorpay"), ProviderUnsupported);
  assert.throws(() => assertBillingTestMode("sk_live_abc", "Stripe"), ProviderUnsupported);
  assert.doesNotThrow(() => assertBillingTestMode("rzp_test_abc", "Razorpay"));
  assert.doesNotThrow(() => assertBillingTestMode("sk_test_abc", "Stripe"));
});
