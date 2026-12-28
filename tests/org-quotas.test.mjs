import assert from "node:assert/strict";
import test from "node:test";
import {
  computeOrgMonthlyOverage,
  evaluateOrgQuota,
  getOrgPlanQuota,
  meterOrgApiCostUnits,
  ORG_PLAN_QUOTAS,
} from "../src/lib/org-quotas.ts";
import { API_LIMITS, PRODUCT_CATALOG } from "../src/config/product.ts";

test("ORG_PLAN_QUOTAS aligns strictly with PRODUCT_CATALOG, API_LIMITS, and ADR-0037", () => {
  assert.equal(ORG_PLAN_QUOTAS.free.maxReportsPerMonth, PRODUCT_CATALOG.free.maxReportsPerMonth);
  assert.equal(ORG_PLAN_QUOTAS.pro.maxReportsPerMonth, null);
  assert.equal(ORG_PLAN_QUOTAS.pro_family.maxProfiles, 5);
  assert.equal(ORG_PLAN_QUOTAS.pro_family.maxMembers, 5);
  assert.equal(ORG_PLAN_QUOTAS.lab.includedApiUnitsPerMonth, API_LIMITS.defaultMonthlyQuota);
  assert.equal(ORG_PLAN_QUOTAS.lab.maxActiveApiKeys, API_LIMITS.maxActiveKeysPerAccount);
  assert.equal(ORG_PLAN_QUOTAS.lab.apiRequestsPerMinute, API_LIMITS.requestsPerMinute);
  assert.equal(getOrgPlanQuota("free").overageEnabled, false);
  assert.equal(getOrgPlanQuota("lab").overageEnabled, true);
});

test("computeOrgMonthlyOverage uses exact integer minor units and never bills non-lab plans", () => {
  const within = computeOrgMonthlyOverage({ plan: "lab", usedUnits: 2_000, currency: "USD" });
  assert.equal(within.overageUnits, 0);
  assert.equal(within.amountMinor, 0);

  const usdOver = computeOrgMonthlyOverage({ plan: "lab", usedUnits: 2_015, currency: "USD" });
  assert.equal(usdOver.overageUnits, 15);
  assert.equal(usdOver.unitPriceMinor, 5);
  assert.equal(usdOver.amountMinor, 75);

  const inrOver = computeOrgMonthlyOverage({ plan: "lab", usedUnits: 2_010, currency: "INR" });
  assert.equal(inrOver.overageUnits, 10);
  assert.equal(inrOver.unitPriceMinor, 400);
  assert.equal(inrOver.amountMinor, 4_000);

  const freePlan = computeOrgMonthlyOverage({ plan: "free", usedUnits: 500, currency: "USD" });
  assert.equal(freePlan.amountMinor, 0);
});

test("meterOrgApiCostUnits delegates cleanly to shared admission cost-unit weights", () => {
  const light = meterOrgApiCostUnits({ pages: 1, modality: "text", llmTier: "economy" });
  const heavy = meterOrgApiCostUnits({ pages: 10, modality: "image", llmTier: "premium" });
  assert.equal(light, 0.25);
  assert.equal(heavy, 40);
  assert.ok(heavy > light * 100);
});

test("evaluateOrgQuota enforces report, API, overage, in-flight, member, profile, and key caps", () => {
  assert.deepEqual(evaluateOrgQuota("free", { kind: "report_upload", usedThisMonth: 2 }), {
    allowed: true,
    remaining: 0,
  });
  assert.deepEqual(evaluateOrgQuota("free", { kind: "report_upload", usedThisMonth: 3 }), {
    allowed: false,
    httpStatus: 402,
    code: "REPORT_QUOTA_EXCEEDED",
  });
  assert.deepEqual(evaluateOrgQuota("pro", { kind: "report_upload", usedThisMonth: 100 }), {
    allowed: true,
    remaining: null,
  });

  // Non-lab plans cannot call API or create keys.
  assert.equal(
    evaluateOrgQuota("pro", {
      kind: "api_request",
      usedUnitsThisMonth: 0,
      requestedUnits: 1,
      inFlightJobs: 0,
    }).allowed,
    false,
  );
  assert.equal(evaluateOrgQuota("pro", { kind: "create_api_key", activeKeys: 0 }).allowed, false);

  // Lab in-flight cap -> 429 with Retry-After.
  const inflight = evaluateOrgQuota("lab", {
    kind: "api_request",
    usedUnitsThisMonth: 10,
    requestedUnits: 1,
    inFlightJobs: 10,
  });
  assert.equal(inflight.allowed, false);
  if (!inflight.allowed) {
    assert.equal(inflight.httpStatus, 429);
    assert.equal(inflight.code, "ORG_IN_FLIGHT_CAP_EXCEEDED");
    assert.ok((inflight.retryAfterSeconds ?? 0) > 0);
  }

  // Lab over-quota fails closed unless overage explicitly enabled.
  const blockedOver = evaluateOrgQuota("lab", {
    kind: "api_request",
    usedUnitsThisMonth: 1_995,
    requestedUnits: 10,
    inFlightJobs: 1,
    allowOverage: false,
  });
  assert.equal(blockedOver.allowed, false);

  const allowedOver = evaluateOrgQuota("lab", {
    kind: "api_request",
    usedUnitsThisMonth: 1_995,
    requestedUnits: 10,
    inFlightJobs: 1,
    allowOverage: true,
    currency: "USD",
  });
  assert.deepEqual(allowedOver, {
    allowed: true,
    remaining: 0,
    overageUnits: 5,
    overageAmountMinor: 25,
  });

  // Family profiles & members.
  assert.equal(
    evaluateOrgQuota("pro_family", { kind: "add_profile", currentProfiles: 4 }).allowed,
    true,
  );
  assert.equal(
    evaluateOrgQuota("pro_family", { kind: "add_profile", currentProfiles: 5 }).allowed,
    false,
  );
  assert.equal(
    evaluateOrgQuota("pro_family", { kind: "add_member", currentMembers: 5 }).allowed,
    false,
  );
  assert.equal(evaluateOrgQuota("lab", { kind: "create_api_key", activeKeys: 5 }).allowed, false);
});
