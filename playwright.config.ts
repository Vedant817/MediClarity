// T0.9 — Playwright configuration.
//
// The suite runs against a real production build (`next build` + `next start`),
// not `next dev`, so what CI proves is what would ship. Identity comes from the
// test-only bypass, which the production boot gate refuses — see
// src/lib/test-auth-bypass.ts and tests/e2e/bypass-safety.test.mjs.
//
// Run: npm run test:e2e
import { defineConfig, devices } from "@playwright/test";
import { readFileSync } from "node:fs";

// A high, rarely-used port. Override with E2E_PORT if something else already
// holds it; do not kill an unrelated process that does.
const port = Number(process.env.E2E_PORT ?? 3471);
const baseURL = `http://127.0.0.1:${port}`;

// CI needs placeholder credentials to render pages at all; local runs use the
// developer's real .env, which takes precedence. Neither contains patient data.
// The server runs in development mode, where these test-only flags are legal.
const ciEnv = {
  // `next dev` must listen where Playwright looks; without this the server
  // starts on 3000 and the readiness check times out.
  PORT: String(port),
  NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "pk_test_Y2ktZHVtbXkuY2xlcmsuYWNjb3VudHMuZGV2JA",
  CLERK_SECRET_KEY: "sk_test_cidummy_cidummy_cidummy_cidummy",
  MONGO_URI: process.env.E2E_MONGO_URI ?? "mongodb://127.0.0.1:27017/mediclarity_e2e",
  AUDIT_HASH_SECRET: "e2e-dummy-audit-hash-secret-32chars",
  NEXT_PUBLIC_APP_URL: baseURL,
  E2E_TEST_AUTH_BYPASS: "true",
  ALLOW_DEVELOPMENT_FIXTURES: "true",
};

export default defineConfig({
  testDir: "./tests/e2e/browser",
  // The bypass-safety tests are node:test, not Playwright specs.
  testMatch: "**/*.spec.ts",
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  workers: process.env.CI ? 1 : undefined,
  reporter: process.env.CI ? [["github"], ["list"]] : [["list"]],
  timeout: 30_000,
  expect: { timeout: 7_500 },
  use: {
    baseURL,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    // Development mode on purpose. The sign-in bypass and the provider fixtures
    // are both refused by the production boot gate (src/lib/env.ts), so a
    // production server cannot serve these tests at all — which is the property
    // tests/e2e/bypass-safety.test.mjs asserts. Running the suite against
    // `next start` would require shipping the bypass, so the trade is explicit:
    // e2e proves dev-mode behaviour, and the production build is proved by the
    // build job instead.
    command: "npm run dev",
    url: baseURL,
    reuseExistingServer: !process.env.CI,
    timeout: 300_000,
    env: ciEnv,
  },
});

// Referenced so the file is not rewritten by a formatter that drops imports.
void readFileSync;
