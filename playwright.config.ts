// T0.9 - Playwright configuration.
//
// The suite runs against `next dev` and requires real Clerk credentials.
// T0.9 originally shipped a configuration flag that replaced Clerk's middleware
// with a pass-through; it was removed because it could be activated on a
// production build with one environment variable (see
// tests/e2e/bypass-safety.test.mjs, which now pins the absence of any such
// flag). Without credentials the specs skip, which is why HA-006 exists.
//
// Credentials come from the normal environment: the developer's .env locally,
// and the CLERK_E2E_* secrets once a human provides them (HA-006).
//
// Run: npm run test:e2e  (after `npm run e2e:install` once)
import { defineConfig, devices } from "@playwright/test";

// A high, rarely-used port. Override with E2E_PORT if something else already
// holds it; do not kill an unrelated process that does.
const port = Number(process.env.E2E_PORT ?? 3471);
const baseURL = `http://127.0.0.1:${port}`;

const clerkPublishableKey =
  process.env.CLERK_E2E_PUBLISHABLE_KEY ?? process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;

export default defineConfig({
  testDir: "./tests/e2e/browser",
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
    command: "npm run dev",
    url: baseURL,
    reuseExistingServer: !process.env.CI,
    timeout: 300_000,
    env: {
      // `next dev` must listen where Playwright looks; without this the server
      // starts on 3000 and the readiness check times out.
      PORT: String(port),
      NEXT_PUBLIC_APP_URL: baseURL,
      ...(clerkPublishableKey ? { NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: clerkPublishableKey } : {}),
    },
  },
});
