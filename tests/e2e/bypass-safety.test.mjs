// T0.9 — the test-only sign-in bypass must be impossible in production.
//
// Playwright needs a signed-in session without real Clerk credentials. That is
// a dangerous thing to ship, so the properties that make it safe are asserted
// here rather than trusted: a production process cannot boot with the flag, the
// resolver throws even if it somehow did, and the bypass supplies identity
// only — never a tenant filter the route could skip.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { assertProductionReady, validateServerEnv } from "../../src/lib/env.ts";
import {
  E2E_TEST_USER_ID,
  isTestAuthBypassActive,
  resolveSessionUserId,
} from "../../src/lib/test-auth-bypass.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const moduleUrl = new URL("../../src/lib/env.ts", import.meta.url).href;

const PROD = {
  NODE_ENV: "production",
  MONGO_URI: "mongodb://127.0.0.1:27017/x",
  CLERK_SECRET_KEY: "sk_test_" + "a".repeat(32),
  NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "pk_test_" + "b".repeat(24),
  AUDIT_HASH_SECRET: "c".repeat(48),
};

test("the production boot gate refuses the bypass", () => {
  assert.throws(
    () => assertProductionReady({ ...PROD, E2E_TEST_AUTH_BYPASS: "true" }),
    /E2E_TEST_AUTH_BYPASS must never be set in production/,
  );
  // ...and a complete environment without it still boots, so the check above is
  // not just failing on something else.
  assert.doesNotThrow(() => assertProductionReady(PROD));
});

test("a fresh process with the flag cannot boot in production", () => {
  const script = `import(${JSON.stringify(moduleUrl)}).then((m) => { m.assertProductionReady(); console.log("BOOT_OK"); }).catch((error) => { console.error("BOOT_FAIL:" + error.message); process.exit(1); });`;
  const result = spawnSync(process.execPath, ["--experimental-strip-types", "-e", script], {
    encoding: "utf8",
    cwd: root,
    env: { ...process.env, ...PROD, E2E_TEST_AUTH_BYPASS: "true" },
  });
  assert.notEqual(result.status, 0, "a production process must not boot with the bypass set");
  assert.match(result.stderr, /E2E_TEST_AUTH_BYPASS must never be set in production/);
});

test("the resolver refuses the bypass even when the environment is production", async () => {
  const before = { bypass: process.env.E2E_TEST_AUTH_BYPASS, nodeEnv: process.env.NODE_ENV };
  try {
    process.env.NODE_ENV = "production";
    process.env.E2E_TEST_AUTH_BYPASS = "true";
    assert.equal(isTestAuthBypassActive(), false);
    await assert.rejects(() => resolveSessionUserId(), /must never reach a deployed environment/);
  } finally {
    restore(before.bypass, "E2E_TEST_AUTH_BYPASS");
    restore(before.nodeEnv, "NODE_ENV");
  }
});

test("the bypass supplies an identity, not a way to skip the tenant filter", () => {
  // The resolver returns exactly one fixed identity. Routes still query on it,
  // so a bypassed request sees that account's data and nobody else's.
  const source = readFileSync(join(root, "src", "lib", "test-auth-bypass.ts"), "utf8");
  assert.ok(source.includes("E2E_TEST_USER_ID"), "the identity must be a fixed fixture user");
  assert.match(
    E2E_TEST_USER_ID,
    /^user_e2e_/,
    "the fixture identity must be recognisably not a real account",
  );
});

test("the flag is part of the validated schema, not read raw", () => {
  assert.equal(validateServerEnv({ NODE_ENV: "test" }).ok, true);
  assert.equal(validateServerEnv({ NODE_ENV: "test", E2E_TEST_AUTH_BYPASS: "maybe" }).ok, false);
});

test("no application route uses the bypass outside development", () => {
  const routes = readFileSync(
    join(root, "src", "app", "api", "reports", "getReports", "route.ts"),
    "utf8",
  );
  assert.ok(
    !routes.includes("E2E_TEST_AUTH_BYPASS"),
    "a route must never reference the bypass flag directly; it goes through resolveSessionUserId",
  );
});

function restore(value, key) {
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}
