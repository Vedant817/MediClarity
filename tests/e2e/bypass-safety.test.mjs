// T0.9 — regression guard for the property the playbook demands of any test
// authentication bypass: it must be impossible in production.
//
// The first implementation shipped an `E2E_TEST_AUTH_BYPASS` flag that swapped
// Clerk's middleware for a pass-through. The Technical Verifier showed it was
// one environment variable from being live on a production build: `next start`
// with NODE_ENV=development served a production bundle in which dashboard pages
// went from 404 to 200. Attempts to close that with a build-time marker failed
// for a mechanical reason: neither Next's `env` config nor a webpack
// DefinePlugin entry reaches the middleware bundle, which is compiled
// separately for the edge runtime.
//
// So the bypass was removed rather than hardened into something that merely
// looked safe. These tests pin the consequence: there is no environment variable
// anywhere in the application that can disable request protection, so the e2e
// suite needs real Clerk credentials (HA-006) and skips without them.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { validateServerEnv } from "../../src/lib/env.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (...parts) => readFileSync(join(root, ...parts), "utf8");

test("the middleware always exports Clerk's protection", () => {
  const middleware = read("src", "middleware.ts");
  assert.match(middleware, /export default clerkProtected/);
  assert.match(middleware, /export default clerkMiddleware|const clerkProtected = clerkMiddleware/);
  // No conditional selection of the middleware may reappear.
  assert.doesNotMatch(
    middleware,
    /export default\s+\w+\s*\?/,
    "middleware selection must not be conditional",
  );
  assert.doesNotMatch(
    middleware,
    /e2e|E2E|bypass|BYPASS/i,
    "no test bypass may live in the middleware",
  );
});

test("no configuration flag can disable request protection", () => {
  const env = read("src", "lib", "env.ts");
  assert.doesNotMatch(env, /E2E_TEST_AUTH_BYPASS/);
  assert.doesNotMatch(env, /E2E_BYPASS_BUILD/);
  // A future bypass must not reappear as "just another env var".
  assert.doesNotMatch(env, /E2E_[A-Z_]*BYPASS/);

  // And the schema has no such key to read.
  const parsed = validateServerEnv({
    NODE_ENV: "development",
    E2E_TEST_AUTH_BYPASS: "true",
    E2E_BYPASS_BUILD: "true",
  });
  // zod strips unknown keys, so the flag is inert rather than honoured.
  assert.equal(parsed.ok, true);
  assert.ok(!("E2E_TEST_AUTH_BYPASS" in parsed.env));
});

test("no route may bypass authentication from configuration", () => {
  const route = read("src", "app", "api", "reports", "getReports", "route.ts");
  assert.match(route, /await auth\(\)/, "the route must authorise per request");
  assert.doesNotMatch(route, /E2E_|NODE_ENV === "test"/);
});

test("the e2e suite does not claim coverage it cannot run without credentials", () => {
  const config = read("playwright.config.ts");
  assert.doesNotMatch(
    config,
    /E2E_TEST_AUTH_BYPASS/,
    "the Playwright config must not enable a bypass; Clerk credentials are required (HA-006)",
  );
  const spec = read("tests", "e2e", "browser", "smoke.spec.ts");
  assert.match(spec, /E2E_CLERK_AVAILABLE/);
  assert.match(spec, /test\.skip/, "tests that need credentials must skip rather than fail");
});
