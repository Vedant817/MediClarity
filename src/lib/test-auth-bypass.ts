// T0.9 — the test-only authentication bypass.
//
// Playwright needs a signed-in session without real Clerk keys. The bypass
// exists so e2e tests can exercise authenticated routes, and it is built to be
// impossible in production rather than merely unlikely:
//
//   1. `E2E_TEST_AUTH_BYPASS` is rejected by the production boot gate
//      (src/lib/env.ts), so a production process refuses to start with it set.
//   2. `resolveSessionUserId()` throws if the bypass is active while
//      NODE_ENV is production, so even a misconfigured process fails loudly on
//      the first authenticated request instead of serving someone else's data.
//
// Nothing in this file bypasses the tenant rule: the bypass only supplies an
// identity, and every route still filters on that identity server-side
// (playbook §1 N6). tests/e2e/bypass-safety.test.mjs asserts both properties.
import { serverEnv } from "./env.ts";

/** Fixed identity used by every e2e test run. Never a real account. */
export const E2E_TEST_USER_ID = "user_e2e_fixture";

export function isTestAuthBypassActive(): boolean {
  return serverEnv.E2E_TEST_AUTH_BYPASS && serverEnv.NODE_ENV !== "production";
}

/**
 * The identity for the current request, from the server session only.
 * Rejects the bypass outside development so a stray flag can never widen
 * access in production.
 */
export async function resolveSessionUserId(): Promise<string | null> {
  if (serverEnv.E2E_TEST_AUTH_BYPASS) {
    if (serverEnv.NODE_ENV === "production") {
      throw new Error(
        "E2E_TEST_AUTH_BYPASS is set in production. This is a test-only escape hatch and must never reach a deployed environment.",
      );
    }
    return E2E_TEST_USER_ID;
  }
  const { auth } = await import("@clerk/nextjs/server");
  const { userId } = await auth();
  return userId ?? null;
}
