// T2.18 - free-tier abuse controls: disposable domains, velocity limits,
// Turnstile verification, and client-signal hashing.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import {
  DEFAULT_VELOCITY_POLICY,
  DISPOSABLE_EMAIL_DOMAINS,
  InMemoryVelocityStore,
  evaluateEmailForFreeTier,
  evaluateVelocityLimit,
  hashClientSignal,
  isDisposableEmail,
  normalizeEmailDomain,
  verifyTurnstileToken,
} from "../src/lib/abuse-controls.ts";

const IP_SENTINEL = "203.0.113.7";
const HASH_SECRET = "test-hash-secret-do-not-use-in-prod";
const TURNSTILE_SECRET = "test-turnstile-secret";

test("normalizeEmailDomain extracts a lowercase domain and strips a trailing dot", () => {
  assert.equal(normalizeEmailDomain("User@Mailinator.COM."), "mailinator.com");
  assert.equal(normalizeEmailDomain("  user@example.com  "), "example.com");
  assert.equal(normalizeEmailDomain("a@sub.example.co.uk"), "sub.example.co.uk");
});

test("normalizeEmailDomain rejects malformed addresses", () => {
  for (const bad of [
    null,
    undefined,
    "",
    "   ",
    "not-an-email",
    "user@",
    "@example.com",
    "user@example",
    "user@@example.com",
    "user@exam ple.com",
    "user@example.",
    "user@.example.com",
    "user@example..com",
    42,
  ]) {
    assert.equal(normalizeEmailDomain(bad), null, `expected null for ${String(bad)}`);
  }
});

test("isDisposableEmail blocks exact domains and parent-domain subdomains", () => {
  assert.equal(isDisposableEmail("user@mailinator.com"), true);
  assert.equal(isDisposableEmail("user@sub.mailinator.com"), true);
  assert.equal(isDisposableEmail("user@a.b.mailinator.com"), true);
  assert.equal(isDisposableEmail("user@guerrillamail.com"), true);
  assert.equal(isDisposableEmail("user@10minutemail.com"), true);
});

test("isDisposableEmail is case/whitespace/trailing-dot insensitive", () => {
  assert.equal(isDisposableEmail("  USER@MAILINATOR.COM.  "), true);
  assert.equal(isDisposableEmail("User@Sub.Mailinator.Com"), true);
});

test("isDisposableEmail allows ordinary domains and look-alikes", () => {
  assert.equal(isDisposableEmail("user@gmail.com"), false);
  assert.equal(isDisposableEmail("user@example.org"), false);
  assert.equal(isDisposableEmail("user@notmailinator.com"), false);
  assert.equal(isDisposableEmail("user@mailinator.com.evil.example"), false);
  assert.equal(isDisposableEmail("not-an-email"), false);
  assert.equal(isDisposableEmail(null), false);
});

test("vendored disposable list is sorted, deduplicated, lowercase, and covers the spec examples", () => {
  const raw = JSON.parse(
    readFileSync(new URL("../src/data/disposable-email-domains.json", import.meta.url), "utf8"),
  );
  assert.ok(Array.isArray(raw));
  assert.ok(raw.length >= 100, `expected 100+ domains, got ${raw.length}`);
  assert.deepEqual(raw, [...raw].sort(), "list must be sorted");
  assert.equal(new Set(raw).size, raw.length, "list must be deduplicated");
  for (const domain of raw) {
    assert.equal(domain, domain.toLowerCase(), `${domain} must be lowercase`);
    assert.match(domain, /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/);
  }
  for (const example of [
    "mailinator.com",
    "guerrillamail.com",
    "10minutemail.com",
    "tempmail.com",
    "yopmail.com",
    "trashmail.com",
    "sharklasers.com",
    "dispostable.com",
    "getnada.com",
    "fakeinbox.com",
    "maildrop.cc",
    "throwawaymail.com",
    "temp-mail.org",
  ]) {
    assert.ok(raw.includes(example), `missing spec example ${example}`);
  }
  assert.deepEqual([...DISPOSABLE_EMAIL_DOMAINS], raw);
});

test("evaluateEmailForFreeTier fails closed on missing or malformed email", () => {
  for (const input of [
    {},
    { email: null },
    { email: "" },
    { email: "nope" },
    { emailVerified: true },
  ]) {
    const result = evaluateEmailForFreeTier(input);
    assert.equal(result.allowed, false);
    assert.equal(result.code, "EMAIL_REQUIRED");
  }
});

test("evaluateEmailForFreeTier requires verified email before disposable screening", () => {
  // Unverified disposable address reports unverified first.
  assert.equal(
    evaluateEmailForFreeTier({ email: "u@mailinator.com", emailVerified: false }).code,
    "EMAIL_UNVERIFIED",
  );
  assert.equal(evaluateEmailForFreeTier({ email: "u@gmail.com" }).code, "EMAIL_UNVERIFIED");
  assert.equal(
    evaluateEmailForFreeTier({ email: "u@gmail.com", emailVerified: undefined }).code,
    "EMAIL_UNVERIFIED",
  );
});

test("evaluateEmailForFreeTier blocks verified disposable addresses and allows ordinary ones", () => {
  const blocked = evaluateEmailForFreeTier({ email: "u@sub.mailinator.com", emailVerified: true });
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.code, "DISPOSABLE_EMAIL");
  assert.ok(!blocked.message.includes("mailinator"), "message must not echo the domain");

  const allowed = evaluateEmailForFreeTier({ email: "u@gmail.com", emailVerified: true });
  assert.deepEqual(allowed, { allowed: true });
});

test("hashClientSignal is deterministic HMAC-SHA256 hex and retains no raw input", () => {
  const a = hashClientSignal(IP_SENTINEL, HASH_SECRET);
  assert.equal(a, hashClientSignal(IP_SENTINEL, HASH_SECRET));
  assert.match(a, /^[0-9a-f]{64}$/);
  assert.ok(!a.includes(IP_SENTINEL));
  assert.notEqual(a, hashClientSignal(IP_SENTINEL, "other-secret"));
  assert.notEqual(a, hashClientSignal("198.51.100.9", HASH_SECRET));
  // Surrounding whitespace on a signal is not significant.
  assert.equal(hashClientSignal(`  ${IP_SENTINEL}  `, HASH_SECRET), a);
});

test("hashClientSignal throws without echoing the value on empty inputs", () => {
  assert.throws(
    () => hashClientSignal(IP_SENTINEL, ""),
    (error) => {
      assert.ok(!error.message.includes(IP_SENTINEL));
      return true;
    },
  );
  assert.throws(() => hashClientSignal("", HASH_SECRET));
  assert.throws(() => hashClientSignal("   ", HASH_SECRET));
});

test("InMemoryVelocityStore counts within a window and rolls over after it", () => {
  let now = 1_000_000;
  const store = new InMemoryVelocityStore({ now: () => now });
  assert.equal(store.getCount("k", 60_000), 0);
  assert.equal(store.increment("k", 60_000), 1);
  assert.equal(store.increment("k", 60_000), 2);
  assert.equal(store.getCount("k", 60_000), 2);
  now += 59_999;
  assert.equal(store.getCount("k", 60_000), 2);
  now += 1; // window boundary reached
  assert.equal(store.getCount("k", 60_000), 0);
  assert.equal(store.increment("k", 60_000), 1);
});

test("InMemoryVelocityStore treats a different windowMs as a fresh window", () => {
  const store = new InMemoryVelocityStore({ now: () => 5_000 });
  store.increment("k", 1_000);
  store.increment("k", 1_000);
  assert.equal(store.getCount("k", 2_000), 0);
});

test("InMemoryVelocityStore is bounded with LRU eviction", () => {
  const store = new InMemoryVelocityStore({ maxEntries: 2, now: () => 1_000 });
  store.increment("a", 60_000);
  store.increment("b", 60_000);
  store.increment("a", 60_000); // refresh a; b is now least recently used
  store.increment("c", 60_000); // evicts b
  assert.equal(store.size, 2);
  assert.equal(store.getCount("b", 60_000), 0);
  assert.equal(store.getCount("a", 60_000), 2);
  assert.equal(store.getCount("c", 60_000), 1);
  assert.throws(() => new InMemoryVelocityStore({ maxEntries: 0 }));
  assert.throws(() => store.increment("", 1_000));
  assert.throws(() => store.increment("k", 0));
});

function recordingStore(now) {
  const inner = new InMemoryVelocityStore({ now });
  const keys = [];
  return {
    keys,
    store: {
      getCount(key, windowMs) {
        keys.push(key);
        return inner.getCount(key, windowMs);
      },
      increment(key, windowMs) {
        keys.push(key);
        return inner.increment(key, windowMs);
      },
    },
  };
}

test("evaluateVelocityLimit enforces the proposed signup-per-IP limit through an injected store", () => {
  let now = 2_000_000;
  const { store, keys } = recordingStore(() => now);
  const ipHash = hashClientSignal(IP_SENTINEL, HASH_SECRET);
  for (let i = 0; i < DEFAULT_VELOCITY_POLICY.signupPerIpPerHour; i += 1) {
    const result = evaluateVelocityLimit({ kind: "signup", ipHash }, store);
    assert.equal(result.allowed, true);
    assert.equal(result.remaining, DEFAULT_VELOCITY_POLICY.signupPerIpPerHour - i - 1);
  }
  const denied = evaluateVelocityLimit({ kind: "signup", ipHash }, store);
  assert.equal(denied.allowed, false);
  assert.equal(denied.code, "RATE_LIMITED");
  assert.equal(denied.remaining, 0);
  assert.ok(denied.retryAfterMs > 0);
  // Denied attempts consume nothing, and keys never contain the raw signal.
  assert.equal(evaluateVelocityLimit({ kind: "signup", ipHash }, store).allowed, false);
  assert.ok(!keys.join(" ").includes(IP_SENTINEL), "velocity keys must be hashed only");
  // Window rollover frees the budget.
  now += 60 * 60 * 1000 + 1;
  assert.equal(evaluateVelocityLimit({ kind: "signup", ipHash }, store).allowed, true);
});

test("evaluateVelocityLimit enforces the per-device daily limit even with a fresh IP", () => {
  const store = new InMemoryVelocityStore({ now: () => 3_000_000 });
  const deviceTokenHash = hashClientSignal("device-token-sentinel", HASH_SECRET);
  for (let i = 0; i < DEFAULT_VELOCITY_POLICY.accountsPerDevicePerDay; i += 1) {
    const ipHash = hashClientSignal(`198.51.100.${i + 1}`, HASH_SECRET);
    assert.equal(
      evaluateVelocityLimit({ action: "signup", ipHash, deviceTokenHash }, store).allowed,
      true,
    );
  }
  const freshIp = hashClientSignal("198.51.100.99", HASH_SECRET);
  const denied = evaluateVelocityLimit(
    { action: "signup", ipHash: freshIp, deviceTokenHash },
    store,
  );
  assert.equal(denied.allowed, false);
  assert.equal(denied.code, "RATE_LIMITED");
});

test("evaluateVelocityLimit fails closed without hashed signals and separates ingest budget", () => {
  const store = new InMemoryVelocityStore({ now: () => 4_000_000 });
  assert.equal(evaluateVelocityLimit({ kind: "signup" }, store).code, "MISSING_SIGNAL");
  assert.equal(evaluateVelocityLimit({ kind: "ingest" }, store).code, "MISSING_SIGNAL");
  assert.equal(
    evaluateVelocityLimit({ kind: "ingest", deviceTokenHash: "abc" }, store).code,
    "MISSING_SIGNAL",
  );

  const ipHash = hashClientSignal(IP_SENTINEL, HASH_SECRET);
  // Exhaust signup budget for this IP; ingest has its own bucket.
  for (let i = 0; i < 5; i += 1) evaluateVelocityLimit({ kind: "signup", ipHash }, store);
  assert.equal(evaluateVelocityLimit({ kind: "signup", ipHash }, store).allowed, false);
  assert.equal(evaluateVelocityLimit({ kind: "ingest", ipHash }, store).allowed, true);
  // Policy overrides apply.
  const limited = new InMemoryVelocityStore({ now: () => 4_000_000 });
  evaluateVelocityLimit({ kind: "ingest", ipHash }, limited, { ingestPerIpPerHour: 1 });
  assert.equal(
    evaluateVelocityLimit({ kind: "ingest", ipHash }, limited, { ingestPerIpPerHour: 1 }).allowed,
    false,
  );
});

function mockFetch(handler) {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, options });
    return handler(url, options);
  };
  fetchImpl.calls = calls;
  return fetchImpl;
}

function jsonResponse(body, { ok = true, status = 200 } = {}) {
  return { ok, status, json: async () => body };
}

function bodyParams(options) {
  return options.body instanceof URLSearchParams ? options.body : new URLSearchParams(options.body);
}

test("verifyTurnstileToken skips when unconfigured outside production", async () => {
  const fetchImpl = mockFetch(async () => jsonResponse({ success: true }));
  const result = await verifyTurnstileToken({
    token: "tok",
    secret: "",
    nodeEnv: "development",
    fetchImpl,
  });
  assert.deepEqual(result, { ok: true, skipped: true, reason: "not_configured" });
  assert.equal(fetchImpl.calls.length, 0);
});

test("verifyTurnstileToken fails closed when unconfigured in production or requireInProd", async () => {
  const fetchImpl = mockFetch(async () => jsonResponse({ success: true }));
  assert.deepEqual(
    await verifyTurnstileToken({ token: "tok", secret: "", nodeEnv: "production", fetchImpl }),
    { ok: false, reason: "missing_secret" },
  );
  assert.deepEqual(
    await verifyTurnstileToken({
      token: "tok",
      secret: "",
      nodeEnv: "development",
      requireInProd: true,
      fetchImpl,
    }),
    { ok: false, reason: "missing_secret" },
  );
  assert.equal(fetchImpl.calls.length, 0);
});

test("verifyTurnstileToken accepts a successful siteverify response and sends hashed remote ip", async () => {
  const fetchImpl = mockFetch(async () =>
    jsonResponse({ success: true, hostname: "example.test" }),
  );
  const remoteIpHash = hashClientSignal(IP_SENTINEL, HASH_SECRET);
  const result = await verifyTurnstileToken({
    token: "tok-123",
    secret: TURNSTILE_SECRET,
    remoteIpHash,
    fetchImpl,
  });
  assert.deepEqual(result, { ok: true });
  assert.equal(fetchImpl.calls.length, 1);
  const [{ url, options }] = fetchImpl.calls;
  assert.equal(url, "https://challenges.cloudflare.com/turnstile/v0/siteverify");
  assert.equal(options.method, "POST");
  const params = bodyParams(options);
  assert.equal(params.get("response"), "tok-123");
  assert.equal(params.get("secret"), TURNSTILE_SECRET);
  assert.equal(params.get("remoteip"), remoteIpHash);
  assert.ok(!JSON.stringify(params.toString()).includes(IP_SENTINEL));
});

test("verifyTurnstileToken rejects missing tokens without calling upstream", async () => {
  const fetchImpl = mockFetch(async () => jsonResponse({ success: true }));
  for (const token of ["", "   ", undefined, null]) {
    assert.deepEqual(await verifyTurnstileToken({ token, secret: TURNSTILE_SECRET, fetchImpl }), {
      ok: false,
      reason: "missing_token",
    });
  }
  assert.equal(fetchImpl.calls.length, 0);
});

test("verifyTurnstileToken rejects invalid tokens, non-strict success, and bad JSON", async () => {
  const invalid = mockFetch(async () =>
    jsonResponse({ success: false, "error-codes": ["invalid-input-response"] }),
  );
  assert.deepEqual(
    await verifyTurnstileToken({ token: "tok", secret: TURNSTILE_SECRET, fetchImpl: invalid }),
    {
      ok: false,
      reason: "verification_failed",
    },
  );

  const stringy = mockFetch(async () => jsonResponse({ success: "true" }));
  assert.equal(
    (await verifyTurnstileToken({ token: "tok", secret: TURNSTILE_SECRET, fetchImpl: stringy }))
      .reason,
    "verification_failed",
  );

  const badJson = mockFetch(async () => ({
    ok: true,
    status: 200,
    json: async () => {
      throw new SyntaxError("Unexpected token");
    },
  }));
  assert.equal(
    (await verifyTurnstileToken({ token: "tok", secret: TURNSTILE_SECRET, fetchImpl: badJson }))
      .reason,
    "verification_failed",
  );
});

test("verifyTurnstileToken fails closed on HTTP 500 and network errors without leaking inputs", async () => {
  const http500 = mockFetch(async () =>
    jsonResponse({ success: true }, { ok: false, status: 500 }),
  );
  const httpResult = await verifyTurnstileToken({
    token: "tok-secret",
    secret: TURNSTILE_SECRET,
    fetchImpl: http500,
  });
  assert.deepEqual(httpResult, { ok: false, reason: "http_error" });

  const throwing = mockFetch(async () => {
    throw new TypeError(`upstream exploded for tok-secret`);
  });
  const netResult = await verifyTurnstileToken({
    token: "tok-secret",
    secret: TURNSTILE_SECRET,
    fetchImpl: throwing,
  });
  assert.deepEqual(netResult, { ok: false, reason: "network_error" });
  for (const result of [httpResult, netResult]) {
    const serialized = JSON.stringify(result);
    assert.ok(!serialized.includes("tok-secret"));
    assert.ok(!serialized.includes(TURNSTILE_SECRET));
  }
});

test("verifyTurnstileToken times out against a hung upstream", async () => {
  const fetchImpl = mockFetch(
    (_url, options) =>
      new Promise((_resolve, reject) => {
        options.signal.addEventListener("abort", () => {
          const error = new Error("The operation was aborted");
          error.name = "AbortError";
          reject(error);
        });
      }),
  );
  const result = await verifyTurnstileToken({
    token: "tok",
    secret: TURNSTILE_SECRET,
    fetchImpl,
    timeoutMs: 20,
  });
  assert.deepEqual(result, { ok: false, reason: "timeout" });
});
