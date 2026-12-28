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
// and the CLERK_E2E_* secrets once a human provides them (HA-006). With usable
// dev-instance keys, global setup (tests/e2e/browser/global-setup.ts) runs
// @clerk/testing's clerkSetup() and ensures the synthetic e2e user exists, so
// signed-in specs execute against the dev instance. Without usable keys the
// setup resolves quietly and those specs skip with a visible reason.
//
// Run: npm run test:e2e  (after `npm run e2e:install` once)
import { defineConfig, devices } from "@playwright/test";

// A high, rarely-used port. Override with E2E_PORT if something else already
// holds it; do not kill an unrelated process that does.
const port = Number(process.env.E2E_PORT ?? 3471);
const baseURL = `http://127.0.0.1:${port}`;

// Forward keys to the dev server only when they are format-usable. A
// malformed placeholder forwarded as-is makes Clerk's middleware throw on
// every request ("Publishable key not valid"), so the webServer readiness
// check never passes and the run times out instead of skipping cleanly.
// Mirrors tests/e2e/browser/e2e-env.ts; keep the two in step.
function looksUsableClerkKey(value: string | undefined, prefix: string): boolean {
  return Boolean(
    value &&
    value.startsWith(prefix) &&
    value.length >= 32 &&
    !/placeholder|your[-_]|xxx|changeme|replace[-_ ]?me|test123/i.test(value),
  );
}

const publishableCandidate =
  process.env.CLERK_E2E_PUBLISHABLE_KEY ?? process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;
const clerkPublishableKey = looksUsableClerkKey(publishableCandidate, "pk_test_")
  ? publishableCandidate
  : undefined;
const secretCandidate = process.env.CLERK_E2E_SECRET_KEY ?? process.env.CLERK_SECRET_KEY;
const clerkSecretKey = looksUsableClerkKey(secretCandidate, "sk_test_")
  ? secretCandidate
  : undefined;

export default defineConfig({
  globalSetup: "./tests/e2e/browser/global-setup.ts",
  globalTeardown: "./tests/e2e/browser/global-teardown.ts",
  testDir: "./tests/e2e/browser",
  testMatch: "**/*.spec.ts",
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  // One `next dev` server serves the whole suite; the Playwright default
  // (half the CPU cores) starves it and flakes Clerk handshakes.
  workers: process.env.CI ? 1 : 4,
  reporter: process.env.CI ? [["github"], ["list"]] : [["list"]],
  timeout: 60_000,
  expect: { timeout: 7_500 },
  use: {
    baseURL,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"] } },
    {
      // Mobile signed-in journey (390px touch). Scoped to the signed-in
      // spec: desktop-oriented smoke specs are not mobile-asserted (yet).
      name: "mobile",
      testMatch: /signed-in\.spec\.ts$/,
      use: {
        viewport: { width: 390, height: 844 },
        isMobile: true,
        hasTouch: true,
        userAgent:
          "Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Mobile Safari/537.36",
      },
    },
  ],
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
      ...(process.env.MONGO_URI ? { MONGO_URI: process.env.MONGO_URI } : {}),
      ...(process.env.ALLOW_DEVELOPMENT_FIXTURES
        ? { ALLOW_DEVELOPMENT_FIXTURES: process.env.ALLOW_DEVELOPMENT_FIXTURES }
        : {}),
      ...(clerkPublishableKey ? { NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: clerkPublishableKey } : {}),
      ...(clerkSecretKey ? { CLERK_SECRET_KEY: clerkSecretKey } : {}),
    },
  },
});
