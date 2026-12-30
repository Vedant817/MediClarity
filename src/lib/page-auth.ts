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
import { auth, currentUser } from "@clerk/nextjs/server";
import {
  hashClerkUserId,
  parseProfileSnapshot,
  PROFILE_COOKIE_NAME,
  profileSnapshotMatchesUser,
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

const EMPTY_PROFILE: Omit<ProfileSnapshot, "userIdHash"> = {
  firstName: null,
  fullName: null,
  imageUrl: null,
  primaryEmail: null,
  primaryPhone: null,
  createdAt: null,
};

/** Display fields only — the binding hash never leaves the server. */
function displayFields(profile: ProfileSnapshot): Omit<ProfileSnapshot, "userIdHash"> {
  return {
    firstName: profile.firstName,
    fullName: profile.fullName,
    imageUrl: profile.imageUrl,
    primaryEmail: profile.primaryEmail,
    primaryPhone: profile.primaryPhone,
    createdAt: profile.createdAt,
  };
}

/**
 * Fresh display profile from the server-side Clerk user, bound to
 * `userId`. Used only on an identity mismatch (see below); any
 * failure degrades to empty fields rather than trusting a cookie.
 */
async function fetchBoundProfile(userId: string): Promise<ProfileSnapshot> {
  const bound: ProfileSnapshot = { ...EMPTY_PROFILE, userIdHash: hashClerkUserId(userId) };
  try {
    const user = await currentUser();
    // auth() already proved this is `userId`'s session; refuse to
    // display fields if Clerk ever disagrees about whose they are.
    if (!user || ("id" in user && user.id !== userId)) return bound;
    return {
      ...bound,
      firstName: user.firstName ?? null,
      fullName: user.fullName ?? null,
      imageUrl: user.imageUrl ?? null,
      primaryEmail: user.primaryEmailAddress?.emailAddress ?? null,
      primaryPhone: user.primaryPhoneNumber?.phoneNumber ?? null,
      createdAt: user.createdAt ? new Date(user.createdAt).toISOString() : null,
    };
  } catch {
    return bound;
  }
}

/**
 * Display identity for signed-in surfaces (ADR-0028): userId from the
 * server session (auth()), profile fields from the httpOnly snapshot
 * cookie (written by POST /api/account/profile-snapshot). The cookie
 * is bound to its account (`userIdHash`): on a hash match it is used
 * with no Clerk Backend API call. On a mismatch — a previous
 * account's cookie in the same browser profile, or a legacy unbound
 * cookie — the cookie is ignored entirely, the profile is fetched
 * fresh via currentUser() for this render, and
 * `profileSnapshotPresent` stays false so the layout's refresher
 * POSTs /api/account/profile-snapshot and resets the cookie.
 * Call only after requireUser — the cookie is display data and is
 * never an authorisation input.
 */
export async function getServerIdentity(userId: string): Promise<ServerIdentity> {
  const store = await cookies();
  const profile = parseProfileSnapshot(store.get(PROFILE_COOKIE_NAME)?.value);
  if (profileSnapshotMatchesUser(profile, userId)) {
    return { userId, ...displayFields(profile!), profileSnapshotPresent: true };
  }
  if (!profile) {
    return { userId, ...EMPTY_PROFILE, profileSnapshotPresent: false };
  }
  const fresh = await fetchBoundProfile(userId);
  return { userId, ...displayFields(fresh), profileSnapshotPresent: false };
}
