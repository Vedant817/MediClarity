// T9.2/T9.4/T9.6/T9.8 (+ T9.9 doc honesty) - scale & reliability controls:
// tenant-prefixed cache keys, admission/backpressure, weighted fairness,
// cost-based hierarchical rate limiting, and data-residency enforcement.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import {
  GLOBAL_CACHE_NAMESPACES,
  InMemoryCacheStore,
  TenantCache,
  globalCacheKey,
  tenantCacheKey,
} from "../src/server/scale/cache.ts";
import {
  InMemoryCostRateLimiter,
  WeightedFairQueueSelector,
  computeRequestCostUnits,
  evaluateAdmission,
  evaluateHierarchicalRateLimit,
  weightedFairSelect,
} from "../src/server/scale/admission.ts";
import {
  ResidencyMismatchError,
  assertRegionEndpointMatch,
  isRegionEndpointMatch,
} from "../src/server/scale/residency.ts";

// --- T9.4 cache keys --------------------------------------------------------

test("tenantCacheKey always emits the t:<orgId>:<namespace>:<key> prefix", () => {
  assert.equal(tenantCacheKey("org-a", "trends", "p1-2026"), "t:org-a:trends:p1-2026");
  assert.equal(tenantCacheKey("org-b", "trends", "p1-2026"), "t:org-b:trends:p1-2026");
  // Same namespace+key under different orgs can never collide.
  assert.notEqual(tenantCacheKey("org-a", "trends", "k"), tenantCacheKey("org-b", "trends", "k"));
});

test("tenantCacheKey rejects collision/injection attempts in every segment", () => {
  const badOrgIds = [
    "",
    "   ",
    "org:a", // colon would forge another tenant's prefix
    "org a",
    "org\tb",
    "org\nb",
    "org\u0000b",
    "../org",
    "..",
    ".",
    "org/name",
    "org\\name",
    "org*",
    "x".repeat(129),
    42,
    null,
  ];
  for (const bad of badOrgIds) {
    assert.throws(() => tenantCacheKey(bad, "trends", "k"), TypeError, `orgId ${String(bad)}`);
  }
  for (const bad of ["", "ns:x", "ns x", "..", "a/b", "*"]) {
    assert.throws(() => tenantCacheKey("org-a", bad, "k"), TypeError, `namespace ${bad}`);
    assert.throws(
      () => tenantCacheKey("org-a", "trends", bad === "" ? "" : bad),
      TypeError,
      `key ${bad}`,
    );
  }
  // The classic smuggle: a key that tries to look like another tenant's key.
  assert.throws(() => tenantCacheKey("org-a", "trends", "t:org-b:trends:p1"), TypeError);
  assert.throws(() => tenantCacheKey("org-a:trends", "trends", "p1"), TypeError);
});

test("globalCacheKey only allows the non-PHI namespace allowlist", () => {
  assert.deepEqual([...GLOBAL_CACHE_NAMESPACES], ["catalog", "analytes", "branding", "domain_org"]);
  assert.equal(globalCacheKey("catalog", "analytes-v3"), "g:catalog:analytes-v3");
  assert.equal(globalCacheKey("domain_org", "lab.example"), "g:domain_org:lab.example");
  for (const bad of [
    "reports",
    "trends",
    "tenant",
    "phi",
    "Catalog",
    "",
    "catalog:x",
    " catalog",
  ]) {
    assert.throws(() => globalCacheKey(bad, "k"), TypeError, `namespace ${bad}`);
  }
  assert.throws(() => globalCacheKey("catalog", "bad:key"), TypeError);
});

test("TenantCache isolates tenants and invalidates by tenant / namespace prefix only", async () => {
  const cache = new TenantCache(new InMemoryCacheStore());
  await cache.set("org-a", "trends", "p1", { v: 1 });
  await cache.set("org-a", "branding", "logo", { v: 2 });
  await cache.set("org-b", "trends", "p1", { v: 3 });

  assert.deepEqual(await cache.get("org-a", "trends", "p1"), { v: 1 });
  assert.deepEqual(await cache.get("org-b", "trends", "p1"), { v: 3 });
  assert.equal(await cache.get("org-b", "branding", "logo"), null);

  // Namespace invalidation hits only that namespace of that tenant.
  assert.equal(await cache.invalidateNamespace("org-a", "trends"), 1);
  assert.equal(await cache.get("org-a", "trends", "p1"), null);
  assert.deepEqual(await cache.get("org-a", "branding", "logo"), { v: 2 });
  assert.deepEqual(await cache.get("org-b", "trends", "p1"), { v: 3 });

  // Tenant invalidation hits only that tenant.
  assert.equal(await cache.invalidateTenant("org-a"), 1);
  assert.equal(await cache.get("org-a", "branding", "logo"), null);
  assert.deepEqual(await cache.get("org-b", "trends", "p1"), { v: 3 });

  // Malformed invalidation targets throw instead of widening the prefix.
  await assert.rejects(() => cache.invalidateTenant("org-b:trends"), TypeError);
  await assert.rejects(() => cache.invalidateNamespace("org-b", "../x"), TypeError);
  assert.deepEqual(await cache.get("org-b", "trends", "p1"), { v: 3 });
});

test("TenantCache global helpers stay inside the global allowlist", async () => {
  const cache = new TenantCache(new InMemoryCacheStore());
  await cache.setGlobal("catalog", "analytes-v3", ["hba1c"]);
  await cache.set("org-a", "catalog", "analytes-v3", ["tenant-copy"]);
  assert.deepEqual(await cache.getGlobal("catalog", "analytes-v3"), ["hba1c"]);
  assert.equal(await cache.invalidateGlobalNamespace("catalog"), 1);
  assert.equal(await cache.getGlobal("catalog", "analytes-v3"), null);
  assert.deepEqual(await cache.get("org-a", "catalog", "analytes-v3"), ["tenant-copy"]);
  await assert.rejects(() => cache.setGlobal("reports", "k", 1), TypeError);
});

test("InMemoryCacheStore enforces TTL expiry and bounded LRU eviction", async () => {
  let now = 100_000;
  const store = new InMemoryCacheStore({ maxEntries: 2, now: () => now });
  await store.set("t:o:ns:a", "A", 1_000);
  await store.set("t:o:ns:b", "B", 1_000);
  assert.equal(await store.get("t:o:ns:a"), "A"); // refresh a; b is now LRU
  await store.set("t:o:ns:c", "C", 1_000); // evicts b
  assert.equal(store.size, 2);
  assert.equal(await store.get("t:o:ns:b"), null);
  assert.equal(await store.get("t:o:ns:a"), "A");

  now += 1_001; // past TTL
  assert.equal(await store.get("t:o:ns:a"), null);
  assert.equal(store.size, 0);

  await store.set("t:o:ns:x", 1);
  assert.equal(await store.del("t:o:ns:x"), 1);
  assert.equal(await store.del("t:o:ns:x"), 0);
  await assert.rejects(() => store.delByPrefix("t:o:*"), TypeError);
  await assert.rejects(() => store.set("bad key", 1), TypeError);
  await assert.rejects(() => store.set("k", 1, 0), TypeError);
  assert.throws(() => new InMemoryCacheStore({ maxEntries: 0 }), TypeError);
});

// --- T9.2 admission control -------------------------------------------------

test("evaluateAdmission sheds sync work over the SLO with 503 + Retry-After", () => {
  const result = evaluateAdmission({
    estimatedQueueWaitMs: 12_000,
    sloMs: 5_000,
    orgInFlight: 0,
    orgCap: 10,
    mode: "sync",
  });
  assert.equal(result.allow, false);
  assert.equal(result.httpStatus, 503);
  assert.ok(result.retryAfterSeconds >= 1);
  assert.equal(typeof result.reason, "string");
  assert.ok(result.reason.length > 0);
});

test("evaluateAdmission admits sync work under the SLO on the consumer lane", () => {
  assert.deepEqual(
    evaluateAdmission({
      estimatedQueueWaitMs: 500,
      sloMs: 5_000,
      orgInFlight: 1,
      orgCap: 10,
      mode: "sync",
    }),
    { allow: true, lane: "consumer" },
  );
});

test("evaluateAdmission still accepts async jobs over the SLO up to the org cap", () => {
  assert.deepEqual(
    evaluateAdmission({
      estimatedQueueWaitMs: 120_000,
      sloMs: 5_000,
      orgInFlight: 3,
      orgCap: 10,
      mode: "async",
    }),
    { allow: true, lane: "b2b" },
  );
});

test("evaluateAdmission returns 429 when the org is at its in-flight cap", () => {
  const asyncResult = evaluateAdmission({
    estimatedQueueWaitMs: 100,
    sloMs: 5_000,
    orgInFlight: 10,
    orgCap: 10,
    mode: "async",
  });
  assert.equal(asyncResult.allow, false);
  assert.equal(asyncResult.httpStatus, 429);
  assert.ok(asyncResult.retryAfterSeconds >= 1);

  const syncResult = evaluateAdmission({
    estimatedQueueWaitMs: 100,
    sloMs: 5_000,
    orgInFlight: 11,
    orgCap: 10,
    mode: "sync",
  });
  assert.equal(syncResult.allow, false);
  assert.equal(syncResult.httpStatus, 429);
});

test("evaluateAdmission honours an explicit server-derived lane and rejects bad input", () => {
  assert.deepEqual(
    evaluateAdmission({
      estimatedQueueWaitMs: 10,
      sloMs: 5_000,
      orgInFlight: 0,
      orgCap: 5,
      mode: "async",
      lane: "consumer",
    }),
    { allow: true, lane: "consumer" },
  );
  const base = { estimatedQueueWaitMs: 0, sloMs: 1_000, orgInFlight: 0, orgCap: 5, mode: "sync" };
  assert.throws(() => evaluateAdmission({ ...base, estimatedQueueWaitMs: -1 }), TypeError);
  assert.throws(() => evaluateAdmission({ ...base, sloMs: 0 }), TypeError);
  assert.throws(() => evaluateAdmission({ ...base, orgInFlight: 1.5 }), TypeError);
  assert.throws(() => evaluateAdmission({ ...base, orgCap: 0 }), TypeError);
  assert.throws(() => evaluateAdmission({ ...base, mode: "batch" }), TypeError);
  assert.throws(() => evaluateAdmission({ ...base, lane: "vip" }), TypeError);
  assert.throws(() => evaluateAdmission(null), TypeError);
});

// --- T9.2 weighted fairness -------------------------------------------------

test("weightedFairSelect serves the consumer lane ahead of a lab batch", () => {
  const selection = weightedFairSelect([
    { orgId: "lab-big", weight: 1, pending: 100, lane: "b2b" },
    { orgId: "consumer", weight: 1, pending: 1, lane: "consumer" },
  ]);
  assert.equal(selection.orgId, "consumer");
  assert.equal(selection.lane, "consumer");
});

test("weightedFairSelect rotates fairly so a 100-doc batch never starves a small org", () => {
  const queues = [
    { orgId: "lab-big", weight: 1, pending: 100, served: 0, lane: "b2b" },
    { orgId: "lab-small", weight: 1, pending: 5, served: 0, lane: "b2b" },
  ];
  const picks = [];
  for (let i = 0; i < 10; i += 1) {
    const selection = weightedFairSelect(queues);
    assert.ok(selection, "expected a selection while work is pending");
    picks.push(selection.orgId);
    queues.find((q) => q.orgId === selection.orgId).served += 1;
  }
  assert.equal(picks[0], "lab-big"); // stable tie-break: first queue
  assert.equal(picks[1], "lab-small"); // small org is served second, not after 100
  assert.equal(picks.filter((id) => id === "lab-small").length, 5);
  assert.equal(picks.filter((id) => id === "lab-big").length, 5);
});

test("weightedFairSelect honours weights over a longer run", () => {
  const queues = [
    { orgId: "heavy", weight: 2, pending: 1_000, served: 0 },
    { orgId: "light", weight: 1, pending: 1_000, served: 0 },
  ];
  const counts = { heavy: 0, light: 0 };
  for (let i = 0; i < 30; i += 1) {
    const selection = weightedFairSelect(queues);
    counts[selection.orgId] += 1;
    queues.find((q) => q.orgId === selection.orgId).served += 1;
  }
  assert.deepEqual(counts, { heavy: 20, light: 10 });
});

test("weightedFairSelect skips drained queues and validates input", () => {
  assert.equal(weightedFairSelect([]), null);
  assert.equal(weightedFairSelect([{ orgId: "a", pending: 0 }]), null);
  assert.equal(
    weightedFairSelect([
      { orgId: "a", pending: 0 },
      { orgId: "b", pending: 2 },
    ]).orgId,
    "b",
  );
  assert.throws(() => weightedFairSelect([{ orgId: "a", weight: 0 }]), TypeError);
  assert.throws(() => weightedFairSelect([{ orgId: "a" }, { orgId: "a" }]), TypeError);
  assert.throws(() => weightedFairSelect([{ orgId: "bad org" }]), TypeError);
  assert.throws(() => weightedFairSelect("nope"), TypeError);
});

test("WeightedFairQueueSelector rotates across repeated calls without caller tracking", () => {
  const selector = new WeightedFairQueueSelector();
  const queues = [
    { orgId: "lab-big", pending: 100, lane: "b2b" },
    { orgId: "lab-small", pending: 3, lane: "b2b" },
  ];
  const picks = [];
  for (let i = 0; i < 6; i += 1) picks.push(selector.select(queues).orgId);
  assert.deepEqual(picks, ["lab-big", "lab-small", "lab-big", "lab-small", "lab-big", "lab-small"]);
  assert.equal(selector.servedCount("lab-small"), 3);
  selector.reset("lab-small");
  assert.equal(selector.servedCount("lab-small"), 0);
  assert.equal(selector.select([{ orgId: "lab-big", pending: 0 }]), null);
});

// --- T9.8 cost units + hierarchical limits ----------------------------------

test("computeRequestCostUnits charges pages x modality factor x tier factor", () => {
  assert.equal(computeRequestCostUnits({ pages: 4, modality: "pdf", llmTier: "standard" }), 4);
  assert.equal(computeRequestCostUnits({ pages: 4, modality: "image", llmTier: "premium" }), 16);
  assert.equal(computeRequestCostUnits({ pages: 2, modality: "text", llmTier: "economy" }), 0.5);
  assert.equal(computeRequestCostUnits({ pages: 3 }), 3); // defaults: pdf + standard
  const imageCost = computeRequestCostUnits({ pages: 1, modality: "image", llmTier: "standard" });
  const textCost = computeRequestCostUnits({ pages: 1, modality: "text", llmTier: "standard" });
  assert.ok(imageCost > textCost, "image pages must cost more than text pages");
});

test("computeRequestCostUnits rejects malformed input", () => {
  for (const bad of [0, -1, 1.5, "3", NaN]) {
    assert.throws(() => computeRequestCostUnits({ pages: bad }), TypeError, `pages ${String(bad)}`);
  }
  assert.throws(() => computeRequestCostUnits({ pages: 1, modality: "video" }), TypeError);
  assert.throws(() => computeRequestCostUnits({ pages: 1, modality: "toString" }), TypeError);
  assert.throws(() => computeRequestCostUnits({ pages: 1, llmTier: "mega" }), TypeError);
  assert.throws(() => computeRequestCostUnits(null), TypeError);
});

test("evaluateHierarchicalRateLimit charges cost units and denies at the tightest scope with headers", async () => {
  const limiter = new InMemoryCostRateLimiter({
    limits: { global: 100, org: 10, apiKey: 6, ip: 1_000 },
    windowMs: 60_000,
    now: () => 1_000_000,
  });
  const subjects = { global: "all", org: "org-a", apiKey: "key-a", ip: "hash-ip-a" };

  const first = await evaluateHierarchicalRateLimit(subjects, 3, limiter);
  assert.equal(first.allowed, true);
  assert.equal(first.costUnits, 3);
  assert.equal(first.headers["RateLimit-Limit"], "6"); // tightest scope after charging
  assert.equal(first.headers["RateLimit-Remaining"], "3");

  const second = await evaluateHierarchicalRateLimit(subjects, 3, limiter);
  assert.equal(second.allowed, true);

  const denied = await evaluateHierarchicalRateLimit(subjects, 3, limiter);
  assert.equal(denied.allowed, false);
  assert.equal(denied.httpStatus, 429);
  assert.equal(denied.scope, "apiKey");
  assert.ok(denied.retryAfterSeconds >= 1);
  assert.equal(denied.headers["RateLimit-Limit"], "6");
  assert.equal(denied.headers["RateLimit-Remaining"], "0");
  assert.ok(Number(denied.headers["RateLimit-Reset"]) >= 1);
  assert.equal(denied.headers["Retry-After"], String(denied.retryAfterSeconds));

  // The denial charged no scope (peek-first): a different key can still spend
  // the org's remaining budget (org used 6 of 10, one more cost-3 fits).
  const otherKey = await evaluateHierarchicalRateLimit(
    { ...subjects, apiKey: "key-b" },
    3,
    limiter,
  );
  assert.equal(otherKey.allowed, true);
});

test("evaluateHierarchicalRateLimit checks scopes in global -> org -> apiKey -> ip order", async () => {
  const limiter = new InMemoryCostRateLimiter({
    limits: { global: 5, org: 5, apiKey: 5, ip: 5 },
    windowMs: 60_000,
    now: () => 2_000_000,
  });
  const subjects = { global: "all", org: "org-x", apiKey: "key-x", ip: "hash-x" };
  assert.equal((await evaluateHierarchicalRateLimit(subjects, 5, limiter)).allowed, true);
  const denied = await evaluateHierarchicalRateLimit(subjects, 1, limiter);
  assert.equal(denied.allowed, false);
  assert.equal(denied.scope, "global"); // global is checked first and reported first

  const ipLimiter = new InMemoryCostRateLimiter({
    limits: { global: 1_000, org: 1_000, apiKey: 1_000, ip: 2 },
    windowMs: 60_000,
    now: () => 3_000_000,
  });
  const ipSubjects = { global: "all", org: "org-y", apiKey: "key-y", ip: "hash-y" };
  assert.equal((await evaluateHierarchicalRateLimit(ipSubjects, 2, ipLimiter)).allowed, true);
  const ipDenied = await evaluateHierarchicalRateLimit(ipSubjects, 1, ipLimiter);
  assert.equal(ipDenied.allowed, false);
  assert.equal(ipDenied.scope, "ip");
});

test("evaluateHierarchicalRateLimit works with a consume-only limiter function and validates input", async () => {
  const calls = [];
  const limiterFn = (scope, subject, costUnits) => {
    calls.push(scope);
    return { allowed: scope !== "org", limit: 10, remaining: 4, resetAfterSeconds: 30 };
  };
  const denied = await evaluateHierarchicalRateLimit(
    { global: "all", org: "org-z", apiKey: "key-z" },
    2,
    limiterFn,
  );
  assert.equal(denied.allowed, false);
  assert.equal(denied.scope, "org");
  assert.deepEqual(calls, ["global", "org"]); // stops at first denial; apiKey never charged

  const limiter = new InMemoryCostRateLimiter({
    limits: { global: 10 },
    windowMs: 60_000,
    now: () => 4_000_000,
  });
  await assert.rejects(
    () => evaluateHierarchicalRateLimit({ global: "all" }, 0, limiter),
    TypeError,
  );
  await assert.rejects(() => evaluateHierarchicalRateLimit({}, 1, limiter), TypeError);
  await assert.rejects(
    () => evaluateHierarchicalRateLimit({ global: "bad subject" }, 1, limiter),
    TypeError,
  );
  await assert.rejects(() => evaluateHierarchicalRateLimit({ global: "all" }, 1, null), TypeError);
});

test("InMemoryCostRateLimiter windows roll over and unconfigured scopes fail loud", async () => {
  let now = 5_000_000;
  const limiter = new InMemoryCostRateLimiter({
    limits: { org: 4 },
    windowMs: 10_000,
    now: () => now,
  });
  assert.equal((await evaluateHierarchicalRateLimit({ org: "org-w" }, 4, limiter)).allowed, true);
  assert.equal((await evaluateHierarchicalRateLimit({ org: "org-w" }, 1, limiter)).allowed, false);
  now += 10_001;
  assert.equal((await evaluateHierarchicalRateLimit({ org: "org-w" }, 1, limiter)).allowed, true);
  await assert.rejects(
    () => evaluateHierarchicalRateLimit({ apiKey: "key-w" }, 1, limiter),
    TypeError,
  );
  assert.throws(() => new InMemoryCostRateLimiter({ limits: { org: 0 } }), TypeError);
});

// --- T9.6 residency -----------------------------------------------------------

test("assertRegionEndpointMatch accepts India-region endpoints for an IN org", () => {
  const s3 = assertRegionEndpointMatch(
    "IN",
    "s3",
    "https://mediclarity.s3.ap-south-1.amazonaws.com/reports",
  );
  assert.equal(s3.ok, true);
  assert.equal(s3.matchedRule, "region_token");
  assert.equal(s3.hostname, "mediclarity.s3.ap-south-1.amazonaws.com");

  assertRegionEndpointMatch("IN", "s3", "https://s3.ap-south-2.amazonaws.com/reports");
  assertRegionEndpointMatch(
    "IN",
    "storage",
    "https://storage.asia-south1.rep.googleapis.com/reports",
  );
});

test("assertRegionEndpointMatch rejects cross-region endpoints for an IN org", () => {
  assert.throws(
    () =>
      assertRegionEndpointMatch(
        "IN",
        "s3",
        "https://mediclarity.s3.us-east-1.amazonaws.com/reports",
      ),
    ResidencyMismatchError,
  );
  assert.throws(
    () => assertRegionEndpointMatch("IN", "s3", "https://s3.eu-west-1.amazonaws.com/reports"),
    ResidencyMismatchError,
  );
  assert.throws(
    () => assertRegionEndpointMatch("IN", "storage", "https://storage.googleapis.com"),
    ResidencyMismatchError,
  );
  assert.throws(
    () => assertRegionEndpointMatch("IN", "llm", "https://api.example.com:443/v1"),
    ResidencyMismatchError,
  );
  // Spoofed attacker domains embedding region tokens or private-IP prefixes must fail closed.
  assert.throws(
    () => assertRegionEndpointMatch("IN", "s3", "https://evil.ap-south-1.attacker.com/reports"),
    ResidencyMismatchError,
  );
  assert.throws(
    () => assertRegionEndpointMatch("IN", "s3", "https://ap-south-1.amazonaws.com.evil.com/x"),
    ResidencyMismatchError,
  );
  assert.throws(
    () => assertRegionEndpointMatch("IN", "s3", "https://10.evil.com:9000/reports"),
    ResidencyMismatchError,
  );
  assert.throws(
    () => assertRegionEndpointMatch("IN", "s3", "https://192.168.evil.com:9000/reports"),
    ResidencyMismatchError,
  );
  // Leading-zero IPv4 octets (octal ambiguity: 010.0.0.1 -> 8.0.0.1) must fail closed.
  assert.throws(
    () => assertRegionEndpointMatch("IN", "mongo", "mongodb://010.0.0.1:27017/app"),
    ResidencyMismatchError,
  );
});

test("assertRegionEndpointMatch accepts loopback and internal cluster endpoints", () => {
  for (const url of [
    "http://127.0.0.1:11434",
    "http://localhost:11434",
    "http://[::1]:8000",
    "http://valkey:6379/0",
    "http://s3:8333",
    "redis://cache.internal:6379",
    "http://worker.queue.svc.cluster.local:8000",
    "http://10.4.2.9:9000",
    "http://192.168.1.20:9000",
  ]) {
    const match = assertRegionEndpointMatch("IN", "svc", url);
    assert.equal(match.matchedRule, "loopback_or_internal", url);
  }
});

test("assertRegionEndpointMatch fails closed on unknown regions and malformed input without leaking credentials", () => {
  assert.throws(
    () => assertRegionEndpointMatch("XX", "s3", "https://s3.ap-south-1.amazonaws.com/x"),
    ResidencyMismatchError,
  );
  assert.throws(
    () => assertRegionEndpointMatch("", "s3", "https://s3.ap-south-1.amazonaws.com"),
    TypeError,
  );
  assert.throws(
    () => assertRegionEndpointMatch("IN", "", "https://s3.ap-south-1.amazonaws.com"),
    TypeError,
  );
  assert.throws(() => assertRegionEndpointMatch("IN", "s3", "not a url"), TypeError);
  assert.throws(() => assertRegionEndpointMatch("IN", "s3", ""), TypeError);

  let caught;
  try {
    assertRegionEndpointMatch(
      "IN",
      "mongo",
      "mongodb://user:s3cr3t-password@db.us-east-1.example.net:27017/app?retryWrites=true",
    );
  } catch (error) {
    caught = error;
  }
  assert.ok(caught instanceof ResidencyMismatchError);
  assert.ok(!caught.message.includes("s3cr3t-password"), "error must not echo URL credentials");
  assert.ok(!caught.message.includes("retryWrites"), "error must not echo URL query");

  // Boolean companion never throws on mismatch.
  assert.equal(isRegionEndpointMatch("IN", "s3", "https://s3.ap-south-1.amazonaws.com/x"), true);
  assert.equal(isRegionEndpointMatch("IN", "s3", "https://s3.us-east-1.amazonaws.com/x"), false);
});

test("assertRegionEndpointMatch is configurable per cell", () => {
  const options = { regionAllowlist: { EU: ["eu-west-1", "europe-west1"] } };
  assertRegionEndpointMatch("EU", "s3", "https://s3.eu-west-1.amazonaws.com/x", options);
  assert.throws(
    () => assertRegionEndpointMatch("EU", "s3", "https://s3.ap-south-1.amazonaws.com/x", options),
    ResidencyMismatchError,
  );
  // Custom allowlist replaces the default: IN is now unconfigured -> fail closed.
  assert.throws(
    () => assertRegionEndpointMatch("IN", "s3", "https://s3.ap-south-1.amazonaws.com/x", options),
    ResidencyMismatchError,
  );
  // Region casing is insignificant.
  assert.equal(
    assertRegionEndpointMatch("in", "s3", "https://s3.ap-south-1.amazonaws.com/x").orgRegion,
    "IN",
  );
});

// --- T9.9 cost model honesty --------------------------------------------------

test("cost-model.csv labels every row measured/sourced/assumption and invents no vendor price", () => {
  const csv = readFileSync(new URL("../docs/company/cost-model.csv", import.meta.url), "utf8");
  const lines = csv.split(/\r?\n/u).filter((line) => line.trim().length > 0);
  const [header, ...rows] = lines;
  const columns = header.split(",");
  assert.deepEqual(columns, [
    "item_id",
    "category",
    "input",
    "input_type",
    "value",
    "unit",
    "source_ref",
    "notes",
  ]);
  assert.ok(rows.length >= 12, `expected a substantive cost model, got ${rows.length} rows`);
  for (const line of rows) {
    const fields = line.split(",");
    assert.equal(fields.length, columns.length, `row must have ${columns.length} fields: ${line}`);
    const inputType = fields[3];
    assert.ok(
      ["measured", "sourced", "assumption"].includes(inputType),
      `row ${fields[0]} has unlabeled input_type "${inputType}"`,
    );
    assert.ok(fields[6].length > 0, `row ${fields[0]} must carry a source_ref`);
    if (inputType === "measured") {
      assert.match(
        fields[6],
        /src\/[^\s]+|docs\/[^\s]+/,
        `measured row ${fields[0]} needs a file path`,
      );
    }
    if (inputType === "sourced") {
      assert.match(
        fields[6],
        /https?:\/\/|TBD/,
        `sourced row ${fields[0]} needs a URL+date or an explicit TBD verify-vendor-page marker`,
      );
    }
  }
  // GPU/OCR/storage vendor prices must never appear as invented numbers:
  // any sourced vendor-price row stays TBD until a human captures the page.
  for (const line of rows) {
    const fields = line.split(",");
    if (fields[3] === "sourced") {
      assert.ok(
        fields[4] === "" || fields[6].includes("TBD"),
        `sourced row ${fields[0]} must not carry an unverified numeric value`,
      );
    }
  }
  assert.ok(csv.includes("gpu"), "cost model must cover GPU cost");
});

test("ops docs cover GPU sensitivity, release engineering, and the DR runbook", () => {
  const costModel = readFileSync(new URL("../docs/ops/COST_MODEL.md", import.meta.url), "utf8");
  for (const needle of [
    "20%",
    "50%",
    "80%",
    "measured",
    "sourced",
    "assumption",
    "model-inputs.json",
  ]) {
    assert.ok(costModel.includes(needle), `COST_MODEL.md missing "${needle}"`);
  }

  const release = readFileSync(
    new URL("../docs/ops/RELEASE_ENGINEERING.md", import.meta.url),
    "utf8",
  );
  for (const needle of ["blue/green", "expand", "migrate", "contract", "deploy/env"]) {
    assert.ok(release.includes(needle), `RELEASE_ENGINEERING.md missing "${needle}"`);
  }

  const dr = readFileSync(new URL("../docs/ops/DR.md", import.meta.url), "utf8");
  for (const needle of ["proposed", "RPO", "RTO", "KMS", "quarterly"]) {
    assert.ok(dr.includes(needle), `DR.md missing "${needle}"`);
  }
});
