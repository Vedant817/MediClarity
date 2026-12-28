// Property test for the production boot gate (fix(boot-gate) 0bcfe38): the
// complete environment boots, and deleting any required key refuses the boot
// and names that key. This is a bounded model check over the fixture's keys.
import assert from "node:assert/strict";
import { test } from "node:test";
import fc from "fast-check";

import { assertProductionReady } from "../src/lib/env.ts";

const PROD = {
  NODE_ENV: "production",
  MONGO_URI: "mongodb://127.0.0.1:27017/test",
  CLERK_SECRET_KEY: `sk_test_${"a".repeat(32)}`,
  NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: `pk_test_${"b".repeat(24)}`,
  AUDIT_HASH_SECRET: "c".repeat(48),
  AI_PROVIDER: "gateway",
  LLM_GATEWAY_BASE_URL: "http://127.0.0.1:8000",
  LLM_GATEWAY_MODEL: "Qwen/Qwen2.5-14B-Instruct",
  VOICE_CAPABILITY_SECRET: "d".repeat(40),
  VOICE_SERVICE_SECRET: "e".repeat(40),
};

// The keys the boot gate actually requires. AI_PROVIDER has a default ("gateway")
// and the voice secrets are optional at boot: the voice feature fails closed at use.
const REQUIRED = [
  "MONGO_URI",
  "CLERK_SECRET_KEY",
  "NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY",
  "AUDIT_HASH_SECRET",
  "LLM_GATEWAY_BASE_URL",
  "LLM_GATEWAY_MODEL",
];
const OPTIONAL = Object.keys(PROD).filter((key) => key !== "NODE_ENV" && !REQUIRED.includes(key));

test("production refuses the hosted provider without the PHI opt-in", () => {
  assert.throws(
    () =>
      assertProductionReady({
        ...PROD,
        AI_PROVIDER: "groq",
        GROQ_API_KEY: "x".repeat(40),
        LLM_GATEWAY_BASE_URL: undefined,
        LLM_GATEWAY_MODEL: undefined,
      }),
    /AI_PROVIDER=groq is refused in production/,
  );
});

test("the complete environment boots", () => {
  assert.equal(assertProductionReady({ ...PROD }).MONGO_URI, PROD.MONGO_URI);
});

test("deleting any single required key refuses the boot and names it", () => {
  assert.deepEqual(OPTIONAL.sort(), [
    "AI_PROVIDER",
    "VOICE_CAPABILITY_SECRET",
    "VOICE_SERVICE_SECRET",
  ]);
  for (const key of REQUIRED) {
    const env = { ...PROD };
    delete env[key];
    assert.throws(
      () => assertProductionReady(env),
      (error) => error.message.includes(key),
      `deleting ${key} must refuse and name it`,
    );
  }
});

test("deleting any key combination that hits a required key refuses the boot", () => {
  fc.assert(
    fc.property(
      fc.uniqueArray(fc.constantFrom(...[...REQUIRED, ...OPTIONAL]), {
        minLength: 1,
        maxLength: 5,
      }),
      (keys) => {
        const env = { ...PROD };
        for (const key of keys) delete env[key];
        if (keys.some((key) => REQUIRED.includes(key)))
          assert.throws(() => assertProductionReady(env));
        else assertProductionReady(env);
      },
    ),
    { numRuns: 100 },
  );
});

test("a short audit secret is refused at any length below the minimum", () => {
  fc.assert(
    fc.property(
      fc.integer({ min: 1, max: 31 }),
      fc.constantFrom("a", "Z", "9", " "),
      (length, character) => {
        const env = { ...PROD, AUDIT_HASH_SECRET: character.repeat(length) };
        assert.throws(() => assertProductionReady(env), /AUDIT_HASH_SECRET/);
      },
    ),
    { numRuns: 50 },
  );
});
