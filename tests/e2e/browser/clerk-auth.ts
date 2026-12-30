// Signed-in test fixture built on @clerk/testing (the sanctioned path).
//
// clerkSetup() runs in global setup and fetches a testing token that bypasses
// Clerk's bot protection for the dev instance; `signedInPage` then registers
// that token on the browser context via setupClerkTestingToken() and signs in
// the synthetic e2e user with a Clerk sign-in ticket (clerk.signIn by email).
// No application auth bypass is involved: middleware and server auth() see a
// real Clerk session for a real (synthetic) dev-instance user.
//
// When dev keys are absent/placeholder, `clerkAvailable` is false, the fixture
// is a pass-through, and specs skip with CLERK_SKIP_REASON (exit 0).
import { test as base, expect, type Page } from "@playwright/test";
import { clerk, clerkSetup, setupClerkTestingToken } from "@clerk/testing/playwright";

import { ensureE2eUser } from "./clerk-user";
import { CLERK_SKIP_REASON, clerkKeysStatus, e2eUserEmail, loadE2eEnv } from "./e2e-env";

loadE2eEnv();

/**
 * True only where global setup proved the dev instance reachable
 * (E2E_CLERK_AVAILABLE=1). The explicit empty verdict means setup already
 * decided the keys are unusable/bogus — skip rather than retrying per test.
 * The keys check is only a fallback for processes that never ran global
 * setup in their env lineage.
 */
const availabilityFlag = process.env.E2E_CLERK_AVAILABLE;
export const clerkAvailable: boolean =
  availabilityFlag === "1" ? true : availabilityFlag === "" ? false : clerkKeysStatus().usable;

export const needsClerk = CLERK_SKIP_REASON;

let setupPromise: Promise<void> | null = null;

/**
 * Guarantee CLERK_FAPI / CLERK_TESTING_TOKEN exist in this worker process.
 * Global setup normally sets them; this lazy retry covers workers that did
 * not inherit the global-setup process environment.
 */
async function ensureClerkTestingSetup(): Promise<void> {
  if (process.env.CLERK_TESTING_TOKEN && process.env.CLERK_FAPI) return;
  setupPromise ??= clerkSetup();
  await setupPromise;
}

let userPromise: Promise<void> | null = null;

/** Find-or-create the synthetic user once per worker (global setup normally
 * already did this; the retry covers workers that did not inherit its env). */
function ensureSyntheticUser(emailAddress: string): Promise<void> {
  if (!userPromise) {
    const secretKey = process.env.CLERK_E2E_SECRET_KEY ?? process.env.CLERK_SECRET_KEY;
    userPromise = secretKey
      ? ensureE2eUser(secretKey, emailAddress)
      : Promise.reject(new Error("CLERK_SECRET_KEY is not available for e2e user setup"));
  }
  return userPromise;
}

interface SignedInFixtures {
  /** Page already signed in as the synthetic e2e user (parked on /login). */
  signedInPage: Page;
}

export const test = base.extend<SignedInFixtures>({
  signedInPage: async ({ page }, use) => {
    if (!clerkAvailable) {
      await use(page);
      return;
    }
    await ensureClerkTestingSetup();
    await setupClerkTestingToken({ page });

    const emailAddress = process.env.E2E_CLERK_USER_EMAIL || e2eUserEmail();
    await ensureSyntheticUser(emailAddress);
    // Clerk's client JS only loads on pages behind ClerkProvider: /login.
    await page.goto("/login", { waitUntil: "domcontentloaded", timeout: 60_000 });
    await clerk.loaded({ page });
    await clerk.signIn({ page, emailAddress });
    await use(page);
  },
});

export { expect };
