// Pure routing disposition for middleware (extracted from src/middleware.ts
// so the F-SU-56 fallthrough contract is property-testable without Clerk).
//
// Semantics mirror the previous createRouteMatcher setup exactly for the
// pattern shapes in use: exact paths, and "(.*)" suffix = path prefix.
//   - "/" signed-in        -> redirect to /dashboard (signed-out: pass)
//   - "/dashboard*"        -> protect (Clerk sign-in gate)
//   - "/api/*" unclassified -> protect
//   - everything else      -> passthrough (public pages self-gate,
//                             classified APIs auth in-route, unknown
//                             pages fall through to the 404 page)

export const PUBLIC_PATTERNS = [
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
  "/api/status",
  "/share(.*)",
  "/api/share/(.*)",
  "/api/v1(.*)",
  "/api/webhooks(.*)",
  "/api/voice/context",
  "/api/voice/usage",
  "/api/cron/retention",
  "/api/reminders/sweep",
  "/api/reminders/unsubscribe",
  "/api/health",
] as const;

export const ROUTE_AUTH_API_PATTERNS = [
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
  "/api/appointments(.*)",
  "/api/labs(.*)",
  "/api/documents(.*)",
  "/api/emergency-card",
  "/api/glossary",
  "/api/imports(.*)",
  "/api/search",
  "/api/subjects(.*)",
  "/api/tasks(.*)",
  "/api/timeline",
  "/api/trends(.*)",
  "/api/visit-preparations(.*)",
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
  "/api/voice/session",
  "/api/voice/vision",
  "/api/voice/transcribe",
] as const;

export type MiddlewareDisposition = "redirect-dashboard" | "protect" | "passthrough";

function matchesPattern(pattern: string, pathname: string): boolean {
  if (pattern.endsWith("(.*)")) {
    return pathname.startsWith(pattern.slice(0, -4));
  }
  return pathname === pattern;
}

function matchesAny(patterns: readonly string[], pathname: string): boolean {
  return patterns.some((p) => matchesPattern(p, pathname));
}

export function middlewareDisposition(pathname: string, signedIn: boolean): MiddlewareDisposition {
  if (pathname === "/") {
    return signedIn ? "redirect-dashboard" : "passthrough";
  }
  if (pathname.startsWith("/dashboard")) {
    return "protect";
  }
  if (
    pathname.startsWith("/api") &&
    !matchesAny(PUBLIC_PATTERNS, pathname) &&
    !matchesAny(ROUTE_AUTH_API_PATTERNS, pathname)
  ) {
    return "protect";
  }
  return "passthrough";
}
