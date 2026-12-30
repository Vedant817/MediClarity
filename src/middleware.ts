import { clerkMiddleware } from "@clerk/nextjs/server";
import { middlewareDisposition } from "@/lib/middleware-disposition";
import { NextResponse } from "next/server";

const clerkProtected = clerkMiddleware(async (auth, req) => {
  // Signed-in visitors never sit on the marketing page: send them home
  // to the dashboard. The route stays static for logged-out visitors.
  const { pathname } = req.nextUrl;
  if (pathname === "/") {
    const { userId } = await auth();
    if (middlewareDisposition(pathname, Boolean(userId)) === "redirect-dashboard") {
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
  if (middlewareDisposition(pathname, false) === "protect") {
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
