// P6 T6.2 — the paywall contract shared by the UI and the routes.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import {
  needsPaywall,
  paywallMomentReached,
  PAYWALL_REPORT_THRESHOLD,
  upgradeRequired,
} from "../src/lib/paywall.ts";

test("the paywall moment is the second report", () => {
  assert.equal(PAYWALL_REPORT_THRESHOLD, 2);
  assert.equal(paywallMomentReached(0), false);
  assert.equal(paywallMomentReached(1), false);
  assert.equal(paywallMomentReached(2), true);
  assert.equal(paywallMomentReached(9), true);
});

test("entitlement flags decide the gate", () => {
  assert.equal(needsPaywall({ trends: false }, "trends"), true);
  assert.equal(needsPaywall({ trends: true }, "trends"), false);
  assert.equal(needsPaywall({}, "share"), true);
  assert.equal(needsPaywall({ share: true, packet: false }, "packet"), true);
});

test("the 402 body is the machine-readable contract", async () => {
  const response = upgradeRequired("trends", "Lab trends require Pro");
  assert.equal(response.status, 402);
  assert.deepEqual(await response.json(), {
    error: "Lab trends require Pro",
    code: "upgrade_required",
    feature: "trends",
    upgradeUrl: "/pricing",
  });
  assert.equal((await upgradeRequired("share").json()).feature, "share");
});

test("the UI renders the paywall card at the gated surfaces", () => {
  for (const file of [
    "src/app/(app)/dashboard/reports/page.tsx",
    "src/app/(app)/dashboard/trends/page.tsx",
  ]) {
    assert.match(readFileSync(file, "utf8"), /<PaywallCard/, file);
  }
});
