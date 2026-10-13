// T0.6 — environment validation: production must refuse to boot with a missing
// or unsafe configuration, and every server read must be validated.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  PHI_ALLOWED_PROVIDERS,
  assertProductionReady,
  getClientEnv,
  validateServerEnv,
} from "../src/lib/env.ts";

const PROD = {
  NODE_ENV: "production",
  MONGO_URI: "mongodb://127.0.0.1:27017/test",
  CLERK_SECRET_KEY: "sk_test_" + "a".repeat(32),
  NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "pk_test_" + "b".repeat(24),
  AUDIT_HASH_SECRET: "c".repeat(48),
  AI_PROVIDER: "ollama",
  VOICE_CAPABILITY_SECRET: "d".repeat(40),
  VOICE_SERVICE_SECRET: "e".repeat(40),
};

const clean = (extra = {}) => {
  const env = { ...PROD, ...extra };
  delete env.__proto__;
  return env;
};

test("a complete production environment validates", () => {
  const result = validateServerEnv(clean());
  assert.equal(result.ok, true);
  assert.equal(assertProductionReady(clean()).MONGO_URI, PROD.MONGO_URI);
});

test("development tolerates absent optional configuration", () => {
  const result = validateServerEnv({ NODE_ENV: "development" });
  assert.equal(result.ok, true);
  assert.equal(getClientEnv({}).NEXT_PUBLIC_SUPPORT_EMAIL, undefined);
});

test("production refuses to boot without the required keys", () => {
  const missing = { ...PROD };
  delete missing.MONGO_URI;
  assert.throws(() => assertProductionReady(missing), /MONGO_URI is required in production/);
});

test("production refuses ALLOW_DEVELOPMENT_FIXTURES", () => {
  assert.throws(
    () => assertProductionReady(clean({ ALLOW_DEVELOPMENT_FIXTURES: "true" })),
    /must not be enabled in production/,
  );
});

test("short secrets are rejected even outside production", () => {
  const result = validateServerEnv({ NODE_ENV: "test", AUDIT_HASH_SECRET: "short" });
  assert.equal(result.ok, false);
  assert.match(result.issues.join(" "), /AUDIT_HASH_SECRET must be at least 32 bytes/);
});

test("AI_PROVIDER is constrained to the PHI allowlist", () => {
  const bad = validateServerEnv({ NODE_ENV: "test", AI_PROVIDER: "some-other-vendor" });
  assert.equal(bad.ok, false);
  for (const provider of PHI_ALLOWED_PROVIDERS) {
    assert.equal(validateServerEnv({ NODE_ENV: "test", AI_PROVIDER: provider }).ok, true);
  }
});

test("empty strings are treated as absent, not as values", () => {
  const result = validateServerEnv(clean({ CLOUDINARY_CLOUD_NAME: "   " }));
  assert.equal(result.ok, true);
  assert.equal(result.env.CLOUDINARY_CLOUD_NAME, undefined);
});

test("client env exposes only NEXT_PUBLIC values", () => {
  const client = getClientEnv({
    NEXT_PUBLIC_APP_URL: "https://app.invalid",
    CLERK_SECRET_KEY: "s",
  });
  assert.equal(client.NEXT_PUBLIC_APP_URL, "https://app.invalid");
  assert.ok(!("CLERK_SECRET_KEY" in client));
});

test("an invalid environment reports the specific offending keys", () => {
  const short = validateServerEnv({ NODE_ENV: "test", AUDIT_HASH_SECRET: "short" });
  assert.equal(short.ok, false);
  assert.match(short.issues.join(" "), /AUDIT_HASH_SECRET/);

  const badProvider = validateServerEnv({ NODE_ENV: "test", AI_PROVIDER: "nope" });
  assert.equal(badProvider.ok, false);
  assert.match(badProvider.issues.join(" "), /AI_PROVIDER/);
});
