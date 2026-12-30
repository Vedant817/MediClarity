// P6 T6.9 -- experiment flags: stable bucketing, kill switches, safe fallback.
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  bucket,
  controlVariant,
  fallbackVariant,
  FLAGS,
  getFlag,
  isFlagKilled,
  killedFlags,
} from "../src/lib/flags.ts";

test("bucketing is stable and spreads across the unit interval", () => {
  // Same input, same bucket, every time.
  assert.equal(bucket("paywall_copy", "user_1"), bucket("paywall_copy", "user_1"));
  // Different flag or user, different bucket (overwhelmingly).
  assert.notEqual(bucket("paywall_copy", "user_1"), bucket("annual_default", "user_1"));
  assert.notEqual(bucket("paywall_copy", "user_1"), bucket("paywall_copy", "user_2"));

  const values = Array.from({ length: 1000 }, (_, index) =>
    bucket("paywall_copy", `user_${index}`),
  );
  assert.ok(values.every((value) => value >= 0 && value < 1));
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  assert.ok(Math.abs(mean - 0.5) < 0.05, `mean ${mean}`);
});

test("the fallback always returns a declared variant, balanced by weight", () => {
  for (const flag of Object.keys(FLAGS)) {
    const counts = new Map();
    for (let index = 0; index < 2000; index += 1) {
      const variant = fallbackVariant(flag, `user_${index}`);
      assert.ok(
        FLAGS[flag].variants.some((item) => item.key === variant),
        `${flag} returned ${variant}`,
      );
      counts.set(variant, (counts.get(variant) ?? 0) + 1);
    }
    for (const variant of FLAGS[flag].variants) {
      const share = counts.get(variant.key) / 2000;
      assert.ok(Math.abs(share - 0.5) < 0.06, `${flag}/${variant.key} share ${share}`);
    }
  }
});

test("kill switches default to all-on and support an explicit none", () => {
  assert.deepEqual(killedFlags(undefined), new Set(Object.keys(FLAGS)));
  assert.equal(killedFlags("none").size, 0);
  assert.deepEqual(
    killedFlags("paywall_copy, annual_default"),
    new Set(["paywall_copy", "annual_default"]),
  );
  assert.equal(isFlagKilled("paywall_copy", "paywall_copy"), true);
  assert.equal(isFlagKilled("paywall_copy", "none"), false);
});

test("a killed flag is control even when PostHog would say otherwise", async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    return Response.json({ featureFlags: { paywall_copy: "benefit" } });
  };
  const killed = await getFlag("paywall_copy", "user_1", {
    fetchImpl,
    killSwitches: "paywall_copy",
  });
  assert.equal(killed, controlVariant("paywall_copy"));
  assert.equal(calls, 0);
});

test("PostHog wins when reachable, and an undeclared variant never escapes", async () => {
  const host = process.env.POSTHOG_HOST;
  const token = process.env.POSTHOG_API_KEY;
  process.env.POSTHOG_HOST = "https://posthog.example";
  process.env.POSTHOG_API_KEY = "ph_test";
  try {
    const good = await getFlag("paywall_copy", "user_1", {
      fetchImpl: async () => Response.json({ featureFlags: { paywall_copy: "benefit" } }),
      killSwitches: "none",
    });
    assert.equal(good, "benefit");

    const objectShape = await getFlag("paywall_copy", "user_1", {
      fetchImpl: async () =>
        Response.json({ featureFlags: { paywall_copy: { variant: "control" } } }),
      killSwitches: "none",
    });
    assert.equal(objectShape, "control");

    const undeclared = await getFlag("paywall_copy", "user_1", {
      fetchImpl: async () => Response.json({ featureFlags: { paywall_copy: "made-up" } }),
      killSwitches: "none",
    });
    assert.equal(undeclared, fallbackVariant("paywall_copy", "user_1"));
  } finally {
    process.env.POSTHOG_HOST = host;
    process.env.POSTHOG_API_KEY = token;
  }
});

test("an unreachable or malformed PostHog falls back without throwing", async () => {
  const host = process.env.POSTHOG_HOST;
  const token = process.env.POSTHOG_API_KEY;
  process.env.POSTHOG_HOST = "https://posthog.example";
  process.env.POSTHOG_API_KEY = "ph_test";
  try {
    for (const fetchImpl of [
      async () => {
        throw new Error("offline");
      },
      async () => new Response("not json", { status: 500 }),
      async () => Response.json({}),
    ]) {
      assert.equal(
        await getFlag("annual_default", "user_1", { fetchImpl, killSwitches: "none" }),
        fallbackVariant("annual_default", "user_1"),
      );
    }
  } finally {
    process.env.POSTHOG_HOST = host;
    process.env.POSTHOG_API_KEY = token;
  }
});

test("every flag documents its guardrails", () => {
  for (const [key, flag] of Object.entries(FLAGS)) {
    assert.ok(flag.guardrails.length > 0, key);
    const total = flag.variants.reduce((sum, variant) => sum + variant.weight, 0);
    assert.equal(total, 100, key);
  }
});
