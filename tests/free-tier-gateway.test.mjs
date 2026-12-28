import assert from "node:assert/strict";
import { test } from "node:test";

import {
  DisallowedPhiProviderError,
  FREE_TIER_API_PRESETS,
  FreeTierFallbackClient,
  FreeTierPoolExhaustedError,
  LlmHttpError,
  buildFreeTierDevClient,
} from "../src/server/llm/index.ts";
import { SecretEgressBlockedError } from "../src/server/security/egress-guard.ts";

const USAGE = { inputTokens: 1, outputTokens: 1, totalTokens: 2 };

test("FREE_TIER_API_PRESETS restricts every preset to non_phi_only", () => {
  for (const preset of Object.values(FREE_TIER_API_PRESETS)) {
    assert.equal(preset.dataClassRestriction, "non_phi_only");
    assert.ok(preset.baseUrl.startsWith("https://"));
  }
});

test("FreeTierFallbackClient refuses dataClass='phi' and production unconditionally (N7)", async () => {
  let called = 0;
  const fakeSlot = {
    id: "groq",
    defaultModel: "llama-3.3-70b-versatile",
    client: {
      complete: async () => {
        called += 1;
        return { content: "ok", model: "m", provider: "groq", usage: USAGE, latencyMs: 1 };
      },
    },
  };

  const devPool = new FreeTierFallbackClient({ providers: [fakeSlot], nodeEnv: "development" });
  await assert.rejects(
    () =>
      devPool.complete({
        task: "summary",
        model: "m",
        tenantCtx: { dataClass: "phi" },
        messages: [{ role: "user", content: "patient report" }],
      }),
    DisallowedPhiProviderError,
  );

  const prodPool = new FreeTierFallbackClient({ providers: [fakeSlot], nodeEnv: "production" });
  await assert.rejects(
    () =>
      prodPool.complete({
        task: "summary",
        model: "m",
        tenantCtx: { dataClass: "synthetic" },
        messages: [{ role: "user", content: "synthetic sample" }],
      }),
    DisallowedPhiProviderError,
  );
  assert.equal(called, 0);
  assert.equal(buildFreeTierDevClient({ groqApiKey: "gsk_x", nodeEnv: "production" }), null);
  assert.equal(buildFreeTierDevClient({ nodeEnv: "development" }), null);
});

test("FreeTierFallbackClient scrubs PII, blocks secrets, and cools down 429 providers", async () => {
  let nowMs = 100_000;
  const seen = [];
  let groqCalls = 0;
  let orCalls = 0;

  const pool = new FreeTierFallbackClient({
    nodeEnv: "development",
    now: () => nowMs,
    baseCooldownMs: 10_000,
    providers: [
      {
        id: "groq",
        defaultModel: "m1",
        client: {
          complete: async (req) => {
            groqCalls += 1;
            seen.push(["groq", req.messages[0].content]);
            throw new LlmHttpError("groq", 429, 30_000);
          },
        },
      },
      {
        id: "openrouter",
        defaultModel: "m2",
        client: {
          complete: async (req) => {
            orCalls += 1;
            seen.push(["openrouter", req.messages[0].content]);
            return {
              content: `Echo: ${req.messages[0].content}`,
              model: "m2",
              provider: "gateway",
              usage: USAGE,
              latencyMs: 5,
            };
          },
        },
      },
    ],
  });

  // Secret egress must fail before hitting any provider.
  await assert.rejects(
    () =>
      pool.complete({
        task: "summary",
        model: "m",
        tenantCtx: { dataClass: "synthetic" },
        messages: [{ role: "user", content: `key=gsk_${"z".repeat(24)}` }],
      }),
    SecretEgressBlockedError,
  );
  assert.equal(groqCalls, 0);

  // First call: groq hits 429 (cools down 30s), falls back to openrouter; distinct emails across
  // messages must receive distinct placeholders and restore without colliding.
  const r1 = await pool.complete({
    task: "summary",
    model: "m",
    tenantCtx: { dataClass: "synthetic" },
    messages: [
      { role: "system", content: "Support contact: ops@example.org" },
      { role: "user", content: "Contact demo@example.org for HbA1c 6.1%" },
    ],
  });
  assert.equal(groqCalls, 1);
  assert.equal(orCalls, 1);
  assert.equal(seen[1][1].includes("ops@example.org"), false);
  // Restore works cleanly on both distinct placeholders.
  const multiEchoPool = new FreeTierFallbackClient({
    nodeEnv: "development",
    providers: [
      {
        id: "openrouter",
        defaultModel: "m2",
        client: {
          complete: async (req) => ({
            content: `${req.messages[0].content} | ${req.messages[1].content}`,
            model: "m2",
            provider: "gateway",
            usage: USAGE,
            latencyMs: 2,
          }),
        },
      },
    ],
  });
  const rMulti = await multiEchoPool.complete({
    task: "summary",
    model: "m2",
    tenantCtx: { dataClass: "synthetic" },
    messages: [
      { role: "system", content: "ops@example.org" },
      { role: "user", content: "demo@example.org" },
    ],
  });
  assert.equal(rMulti.content, "ops@example.org | demo@example.org");
  assert.ok(r1.content.includes("ops@example.org"));

  // Second call within 30s skips groq immediately without making a wasted HTTP call.
  nowMs += 5_000;
  await pool.complete({
    task: "summary",
    model: "m",
    tenantCtx: { dataClass: "synthetic" },
    messages: [{ role: "user", content: "Synthetic check" }],
  });
  assert.equal(groqCalls, 1);
  assert.equal(orCalls, 2);

  // After cooldown expires, groq is tried again.
  nowMs += 30_000;
  const bothDown = new FreeTierFallbackClient({
    nodeEnv: "development",
    now: () => nowMs,
    providers: [
      {
        id: "groq",
        defaultModel: "m1",
        client: {
          complete: async () => {
            throw new LlmHttpError("groq", 503);
          },
        },
      },
    ],
  });
  await assert.rejects(
    () =>
      bothDown.complete({
        task: "summary",
        model: "m",
        tenantCtx: { dataClass: "public" },
        messages: [{ role: "user", content: "hello" }],
      }),
    FreeTierPoolExhaustedError,
  );
});
