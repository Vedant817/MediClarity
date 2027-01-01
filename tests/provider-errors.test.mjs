// B02 (reliability plan §11): typed provider errors + retry policy.
// Retry only transient kinds (timeout / rate-limited / unavailable);
// invalid payloads, unsupported content, consent and config failures
// must fail fast instead of burning quota on identical retries.
import test from "node:test";
import assert from "node:assert/strict";
import { classifyProviderError, ProviderError } from "../src/lib/provider-errors.ts";
import { invokeWithRetry, isTransientLLMError } from "../src/lib/llm.ts";

const kindOf = (err) => classifyProviderError(err, "test").kind;

test("classifier maps statuses and messages onto the taxonomy", () => {
  assert.equal(kindOf({ status: 429 }), "rate-limited");
  assert.equal(kindOf(new Error("Rate limit reached, try again in 13s")), "rate-limited");
  assert.equal(kindOf({ status: 402 }), "rate-limited");
  assert.equal(classifyProviderError({ status: 402 }).retryable, false);
  assert.equal(kindOf({ status: 408 }), "timeout");
  assert.equal(kindOf(new Error("Request timed out after 30s")), "timeout");
  assert.equal(kindOf({ code: "ETIMEDOUT" }), "timeout");
  assert.equal(kindOf({ status: 503 }), "unavailable");
  assert.equal(kindOf(new Error("fetch failed")), "unavailable");
  assert.equal(kindOf({ code: "ECONNRESET" }), "unavailable");
  assert.equal(kindOf({ status: 400 }), "invalid-payload");
  assert.equal(kindOf({ status: 422 }), "invalid-payload");
  assert.equal(kindOf({ status: 415 }), "unsupported-content");
  assert.equal(kindOf(new Error("AI processing consent was withdrawn")), "consent-denied");
  assert.equal(kindOf(new Error("storage bucket not found")), "storage-unavailable");
  assert.equal(kindOf(new Error("something entirely unexpected")), "unknown");
  assert.equal(kindOf(null), "unknown");
});

test("retryable flags: only transient kinds retry", () => {
  assert.equal(classifyProviderError({ status: 429 }).retryable, true);
  assert.equal(classifyProviderError({ status: 503 }).retryable, true);
  assert.equal(classifyProviderError(new Error("timed out")).retryable, true);
  assert.equal(classifyProviderError({ status: 400 }).retryable, false);
  assert.equal(classifyProviderError({ status: 415 }).retryable, false);
  assert.equal(classifyProviderError(new Error("consent denied")).retryable, false);
  assert.equal(classifyProviderError(new Error("mystery")).retryable, false);
});

test("classifier preserves identity and original message", () => {
  const typed = new ProviderError("timeout", "slow provider", { provider: "llm" });
  assert.equal(classifyProviderError(typed), typed);
  const original = new Error("Rate limit reached, try again in 13s");
  const classified = classifyProviderError(original, "llm");
  assert.equal(classified.message, original.message);
  assert.equal(classified.provider, "llm");
});

test("invokeWithRetry retries transient failures then succeeds", async () => {
  let attempts = 0;
  const result = await invokeWithRetry(
    async () => {
      attempts += 1;
      if (attempts < 3) throw Object.assign(new Error("503 overloaded"), { status: 503 });
      return "ok";
    },
    { sleep: async () => undefined },
  );
  assert.equal(result, "ok");
  assert.equal(attempts, 3);
});

test("invokeWithRetry does not retry invalid payloads", async () => {
  let attempts = 0;
  await assert.rejects(
    invokeWithRetry(
      async () => {
        attempts += 1;
        throw Object.assign(new Error("invalid request"), { status: 400 });
      },
      { sleep: async () => undefined },
    ),
    /invalid request/,
  );
  assert.equal(attempts, 1);
});

test("invokeWithRetry exhausts retries on persistent timeouts", async () => {
  let attempts = 0;
  await assert.rejects(
    invokeWithRetry(
      async () => {
        attempts += 1;
        throw new Error("Request timed out");
      },
      { retries: 2, sleep: async () => undefined },
    ),
    /timed out/,
  );
  assert.equal(attempts, 3);
});

test("isTransientLLMError agrees with the classifier", () => {
  assert.equal(isTransientLLMError({ status: 503 }), true);
  assert.equal(isTransientLLMError({ status: 400 }), false);
  assert.equal(isTransientLLMError(new Error("Model did not return JSON")), false);
});
