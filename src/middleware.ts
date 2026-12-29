import { clerkMiddleware, createRouteMatcher } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";

const unprotectedRoute = createRouteMatcher([
  "/",
  "/sample",
  "/login(.*)",
  "/signup(.*)",
  "/contact",
  "/pricing",
  "/privacy",
  "/terms",
  "/disclaimer",
  "/refund",
  "/accuracy",
  "/trust",
  "/.well-known/security.txt",
  "/lab-tests(.*)",
  "/api-docs",
  "/status",
  "/offline",
  // Public component-state probe for the status page/monitors; booleans
  // and provider names only, no user data (same posture as /api/health).
  "/api/status",
  "/share(.*)",
  "/api/share/(.*)",
  "/api/v1(.*)",
  "/api/webhooks(.*)", //? This is the unprotected api route for the webhook integration using third party services.
  // Exact service-to-service endpoints; each authenticates the Cloudflare Worker
  // with a timestamped, single-use HMAC request inside the route.
  "/api/voice/context",
  "/api/voice/usage",
  // Secret-authenticated cron sweeps and signed one-click email unsubscribe.
  "/api/cron/retention",
  "/api/reminders/sweep",
  "/api/reminders/unsubscribe",
  // Liveness/provider-readiness probe for uptime monitors; returns no user
  // data (provider status + machine-readable degradation reasons only).
  "/api/health",
]);

// These APIs enforce Clerk auth in the route itself so callers receive a
// machine-readable 401 instead of a middleware rewrite to a 404 page.
const routeAuthenticatedApi = createRouteMatcher([
  "/api/account(.*)",
  "/api/admin(.*)",
  "/api/feedback",
  "/api/onboarding",
  "/api/reminders(.*)",
  "/api/uploads/sessions(.*)",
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
  "/api/appointments(.*)", // REST twin of the appointment server actions (mobile, ADR-0047)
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
  // Live camera + voice assistant (ADR-0050): ephemeral single-frame vision + STT.
  "/api/voice/vision",
  "/api/voice/transcribe",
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
  // Protect the signed-in app surface and unclassified APIs only.
  // Unknown page paths must fall through to the 404 page for everyone:
  // protecting every non-public path sent signed-out visitors typing a
  // bad URL (or following a stale link) to sign-in instead of a 404
  // (live-QA find 2026-12-29, F-SU-56; flagged independently by
  // TestSprite local runs). Classified APIs and public pages keep their
  // existing in-route auth / self-gating behavior.
  const { pathname } = req.nextUrl;
  if (pathname.startsWith("/dashboard")) {
    await auth.protect();
  } else if (pathname.startsWith("/api") && !unprotectedRoute(req) && !routeAuthenticatedApi(req)) {
    await auth.protect();
  }

  // P5: one correlation id per request, shared by logs, traces and the
  // response the client sees. An inbound value is honoured only when it is a
  // sane token; it is never reflected blindly.
  const incoming = req.headers.get("x-request-id");
  const requestId =
    incoming && /^[A-Za-z0-9._:-]{1,128}$/.test(incoming) ? incoming : crypto.randomUUID();
  const requestHeaders = new Headers(req.headers);
  requestHeaders.set("x-request-id", requestId);
  const response = NextResponse.next({ request: { headers: requestHeaders } });
  response.headers.set("x-request-id", requestId);
  return response;
});

export default clerkProtected;

export const config = {
  matcher: [
    // Skip Next.js internals and all static files, unless found in search params
    "/((?!_next|[^?]*\\.(?:html?|css|m?js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest|glb|gltf|bin|wasm)).*)",
    // Always run for API routes
    // '/(api|trpc)(.*)',
  ],
};
