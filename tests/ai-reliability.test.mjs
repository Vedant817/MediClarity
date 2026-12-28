// Goal 6/7 reliability: per-task AI kill switches + in-memory rate limiter.
// Env must be set before importing src modules (serverEnv parses at import).
process.env.AI_KILL_CHAT = "true";
process.env.AI_PROVIDER = "gateway";

import assert from "node:assert/strict";
import { test } from "node:test";

const { getLLM, AiProviderKilledError } = await import("../src/lib/llm.ts");
const { rateLimit, resetRateLimits } = await import("../src/lib/rate-limit.ts");

test("kill switch disables only the killed task with a coded error", () => {
  assert.throws(
    () => getLLM("chat"),
    (err) => err instanceof AiProviderKilledError && err.code === "AI_PROVIDER_KILLED",
  );
  // Other tasks still construct a model client (no network at construction).
  assert.doesNotThrow(() => getLLM("summary"));
});

test("rate limiter admits up to capacity then refuses with retry-after", () => {
  resetRateLimits();
  for (let i = 0; i < 3; i += 1) {
    assert.equal(rateLimit("k1", { capacity: 3, refillPerMinute: 60 }).ok, true);
  }
  const blocked = rateLimit("k1", { capacity: 3, refillPerMinute: 60 });
  assert.equal(blocked.ok, false);
  assert.ok(blocked.retryAfterSeconds >= 1);
  // A different key is unaffected.
  assert.equal(rateLimit("k2", { capacity: 3, refillPerMinute: 60 }).ok, true);
});
