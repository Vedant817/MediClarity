// T0.13 — per-request authorisation for server-rendered pages.
//
// THE PROBLEM
// 21 of the 22 pages in src/app contain no `auth()` call. They are protected by
// Clerk's middleware and nothing else. The T0.9 verifier proved what that means
// in practice: with the middleware disabled, `/dashboard` went from 404 to 200.
// A single choke point, and it is not one the application controls.
//
// THE FIX
// One helper, used by every page, that:
//   1. derives identity from the server session only (never from props/params/
//      searchParams, which is where a client could smuggle it),
//   2. redirects an anonymous visitor to sign-in instead of rendering a shell,
//   3. is cheap enough to call on every page.
//
// Defending in depth matters here: if the middleware is ever misconfigured, this
// still refuses. If this helper is ever forgotten on a page, the middleware is
// still there. Neither layer is trusted alone.
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { auth } from "@clerk/nextjs/server";
import {
  parseProfileSnapshot,
  PROFILE_COOKIE_NAME,
  type ProfileSnapshot,
} from "./profile-snapshot.ts";

/** Where an anonymous visitor is sent, preserving where they were going. */
function signInPath(returnTo: string): string {
  return `/login?redirect_url=${encodeURIComponent(returnTo)}`;
}

export interface PageIdentity {
  userId: string;
  orgId: string | null;
}

/**
 * Require a signed-in user for a server component.
 *
 * @param returnTo the path being protected, used to send the visitor back after
 *                 signing in. Pass a literal path, never a value derived from
 *                 the request.
 * @throws NEXT_REDIRECT when there is no session.
 */
export async function requireUser(returnTo: string): Promise<PageIdentity> {
  const { userId, orgId } = await auth();
  if (!userId) redirect(signInPath(returnTo));
  return { userId, orgId: orgId ?? null };
}

/**
 * The signed-in user, or null. For pages that render differently when signed in
 * but must still be public. Never use this to gate data access in an API route.
 */
export async function optionalUserId(): Promise<string | null> {
  const { userId } = await auth();
  return userId ?? null;
}

export type ServerIdentity = {
  userId: string;
  firstName: string | null;
  fullName: string | null;
  imageUrl: string | null;
  primaryEmail: string | null;
  primaryPhone: string | null;
  createdAt: string | null;
  profileSnapshotPresent: boolean;
};

const EMPTY_PROFILE: ProfileSnapshot = {
  firstName: null,
  fullName: null,
  imageUrl: null,
  primaryEmail: null,
  primaryPhone: null,
  createdAt: null,
};

/**
 * Display identity for signed-in surfaces (ADR-0028): userId from the
 * server session (auth()), profile fields from the httpOnly snapshot
 * cookie (written by POST /api/account/profile-snapshot). No Clerk
 * Backend API call on the render path. Call only after requireUser —
 * the cookie is display data and is never an authorisation input.
 */
export async function getServerIdentity(userId: string): Promise<ServerIdentity> {
  const store = await cookies();
  const profile = parseProfileSnapshot(store.get(PROFILE_COOKIE_NAME)?.value);
  return {
    userId,
    ...(profile ?? EMPTY_PROFILE),
    profileSnapshotPresent: profile !== null,
  };
}
