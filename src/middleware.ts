import { clerkMiddleware, createRouteMatcher } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";
import { serverEnv } from "@/lib/env";

const unprotectedRoute = createRouteMatcher([
  "/",
  "/login(.*)",
  "/signup(.*)",
  "/contact",
  "/pricing",
  "/privacy",
  "/terms",
  "/share(.*)",
  "/api/share/(.*)",
  "/api/v1(.*)",
  "/api/webhooks(.*)", //? This is the unprotected api route for the webhook integration using third party services.
  // Exact service-to-service endpoint; it authenticates the Cloudflare Worker
  // with a timestamped, single-use HMAC request inside the route.
  "/api/voice/context",
]);

// These APIs enforce Clerk auth in the route itself so callers receive a
// machine-readable 401 instead of a middleware rewrite to a 404 page.
const routeAuthenticatedApi = createRouteMatcher([
  "/api/user-data",
  "/api/upload",
  "/api/ocr",
  "/api/summaries",
  "/api/translate",
  "/api/availability",
  "/api/reports(.*)",
  "/api/chat(.*)",
  "/api/chatbot(.*)",
  "/api/appointment/scheduler(.*)",
  "/api/labs",
  "/api/triage",
  "/api/visualize",
  "/api/meds(.*)",
  "/api/education",
  "/api/settings",
  "/api/billing(.*)",
  "/api/share",
  "/api/api-keys(.*)",
  "/api/lab-brand(.*)",
  "/api/providers",
  // Keep this exact: all other voice endpoints remain protected by default.
  "/api/voice/session",
]);

const clerkProtected = clerkMiddleware(async (auth, req) => {
  // Signed-in visitors never sit on the marketing page: send them home
  // to the dashboard. The route stays static for logged-out visitors.
  if (req.nextUrl.pathname === "/") {
    const { userId } = await auth();
    if (userId) {
      const dashboard = req.nextUrl.clone();
      dashboard.pathname = "/dashboard";
      return NextResponse.redirect(dashboard);
    }
    return;
  }
  if (!unprotectedRoute(req) && !routeAuthenticatedApi(req)) await auth.protect();
});

/**
 * T0.9 — the Playwright bypass skips Clerk's middleware entirely.
 *
 * Clerk's middleware performs a live handshake, so an e2e run without real
 * Clerk credentials fails every page with a 400 before any test logic runs.
 * This replacement is selected only when `E2E_TEST_AUTH_BYPASS` is set *and*
 * NODE_ENV is not production: the production boot gate refuses to start with
 * that flag (src/lib/env.ts), so the bypass cannot reach a deployed process.
 *
 * It removes request-level protection, so it must never widen access to real
 * data. It is paired with src/lib/test-auth-bypass.ts, which supplies the only
 * identity the e2e identity can be, and with tests/e2e/bypass-safety.test.mjs,
 * which asserts both properties.
 */
const e2eBypassActive = serverEnv.E2E_TEST_AUTH_BYPASS && serverEnv.NODE_ENV !== "production";

export default e2eBypassActive
  ? function middlewareForE2E() {
      return NextResponse.next();
    }
  : clerkProtected;

export const config = {
  matcher: [
    // Skip Next.js internals and all static files, unless found in search params
    "/((?!_next|[^?]*\\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest|glb|gltf|bin|wasm)).*)",
    // Always run for API routes
    // '/(api|trpc)(.*)',
  ],
};
