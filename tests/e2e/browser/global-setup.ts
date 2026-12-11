// Playwright global setup for the signed-in suite (HA-006 path).
//
// With usable Clerk dev-instance keys (from the environment or .env), this
// runs @clerk/testing's clerkSetup() — which fetches a testing token from the
// Clerk Backend API and sets CLERK_FAPI / CLERK_TESTING_TOKEN for the run —
// and ensures the synthetic e2e user exists in that dev instance so the
// ticket-based sign-in in clerk-auth.ts can succeed.
//
// Without usable keys this resolves quietly (one warning line) and leaves
// E2E_CLERK_AVAILABLE unset, so every credential-gated spec skips visibly
// with exit 0 instead of failing the whole run. Secret values are never
// logged; Clerk API error messages (which contain no key material) may be.
import { clerkSetup } from "@clerk/testing/playwright";

import { ensureE2eUser } from "./clerk-user";
import { clerkKeysStatus, e2eUserEmail, loadE2eEnv, safeErrorMessage } from "./e2e-env";

export default async function globalSetup(): Promise<void> {
  loadE2eEnv();
  // Explicit empty verdict (not merely unset): workers inherit this, so
  // credential-gated specs skip even when the keys are format-valid but
  // bogus (e.g. CI dummy values) and clerkSetup() below fails. On success
  // this becomes "1". Boolean("") is false, which also keeps the smoke
  // spec's E2E_CLERK_AVAILABLE gate correct.
  process.env.E2E_CLERK_AVAILABLE = "";

  const status = clerkKeysStatus();
  if (!status.usable) {
    console.warn(
      `[e2e] Clerk dev keys not usable (${status.reason}); signed-in specs will skip (HA-006).`,
    );
    return;
  }

  try {
    await clerkSetup();
  } catch (error) {
    console.warn(
      `[e2e] clerkSetup() failed: ${safeErrorMessage(error)}; signed-in specs will skip.`,
    );
    return;
  }

  const secretKey = process.env.CLERK_E2E_SECRET_KEY ?? process.env.CLERK_SECRET_KEY;
  if (!secretKey) {
    console.warn("[e2e] CLERK_SECRET_KEY unavailable after setup; signed-in specs will skip.");
    return;
  }

  try {
    await ensureE2eUser(secretKey, e2eUserEmail());
  } catch (error) {
    console.warn(
      `[e2e] synthetic e2e user setup failed: ${safeErrorMessage(error)}; signed-in specs will skip.`,
    );
    return;
  }

  process.env.E2E_CLERK_AVAILABLE = "1";
  process.env.E2E_CLERK_USER_EMAIL = e2eUserEmail();
  console.log("[e2e] Clerk testing setup ready for the dev instance (synthetic user).");
}
