import test from "node:test";
import assert from "node:assert/strict";
import {
  API_LIMITS,
  formatMoney,
  formatUsd,
  planPrices,
  PRODUCT_CATALOG,
  SUPPORTED_CURRENCIES,
} from "../src/config/product.ts";

test("commercial display values and enforced limits share one catalog", () => {
  assert.equal(PRODUCT_CATALOG.free.maxReportsPerMonth, 3);
  assert.equal(formatUsd(planPrices("pro", "USD")), "$19");
  assert.equal(formatUsd(planPrices("lab", "USD")), "$99");
  assert.equal(formatUsd(PRODUCT_CATALOG.lab.prices.USD.usage), "$0.05");
});

test("every supported currency prices every paid plan, monthly and annually", () => {
  for (const currency of SUPPORTED_CURRENCIES) {
    for (const plan of ["pro", "lab"]) {
      const monthly = planPrices(plan, currency, "month");
      const annual = planPrices(plan, currency, "year");
      assert.ok(monthly > 0, `${plan} ${currency} monthly`);
      assert.ok(annual > 0, `${plan} ${currency} annual`);
      // The annual point is a discount, never a surcharge.
      assert.ok(annual < monthly * 12, `${plan} ${currency} annual must beat 12 months`);
      assert.equal(Number.isInteger(monthly), true);
    }
  }
  // The proposed INR points are configuration, formatted for India.
  assert.equal(formatMoney(planPrices("pro", "INR"), "INR"), "₹1,499");
  assert.equal(formatMoney(planPrices("lab", "INR"), "INR"), "₹7,999");
  assert.equal(formatMoney(PRODUCT_CATALOG.lab.prices.INR.usage, "INR"), "₹4");
  // An unsupported currency is an error, not a silent zero.
  assert.throws(() => planPrices("pro", "EUR"));
});

test("Lab API operational limits are explicit product policy", () => {
  assert.equal(API_LIMITS.requestsPerMinute, 10);
  assert.equal(API_LIMITS.defaultMonthlyQuota, 2_000);
  assert.equal(API_LIMITS.maxActiveKeysPerAccount, 5);
});
