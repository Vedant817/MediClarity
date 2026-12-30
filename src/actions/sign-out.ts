"use server";

// Server-action sign-out (ADR-0028): replaces ClerkJS useClerk().signOut
// on signed-in surfaces so (app) pages need no ClerkProvider. Revokes
// the Clerk session via Backend API (best-effort), deletes every
// Clerk/session cookie this browser holds plus our display snapshot,
// then redirects to /login. Identity for the NEXT request again comes
// from auth() — with cookies gone the middleware treats us as anon.
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { auth } from "@clerk/nextjs/server";
import { serverEnv } from "@/lib/env";
import { PROFILE_COOKIE_NAME } from "@/lib/profile-snapshot";

const SESSION_COOKIE_PREFIXES = ["__session", "__client_uat", "__clerk"];

export async function signOutAction(): Promise<void> {
  try {
    const { sessionId } = await auth();
    const secret = serverEnv.CLERK_SECRET_KEY;
    if (sessionId && secret) {
      // Best-effort revocation must never hold sign-out hostage: an
      // unbounded fetch to a slow/unreachable API left the button spinning
      // forever with the session alive (wave-1 strong QA W27).
      await fetch(`https://api.clerk.com/v1/sessions/${sessionId}/revoke`, {
        method: "POST",
        headers: { Authorization: `Bearer ${secret}` },
        signal: AbortSignal.timeout(5_000),
      }).catch(() => {});
    }
  } catch {
    // Revocation is best-effort; cookie deletion below is the sign-out.
  }

  const store = await cookies();
  for (const cookie of store.getAll()) {
    if (
      SESSION_COOKIE_PREFIXES.some((p) => cookie.name.startsWith(p)) ||
      cookie.name === PROFILE_COOKIE_NAME ||
      cookie.name === "mc_first_name"
    ) {
      store.delete(cookie.name);
    }
  }
  redirect("/login");
}
