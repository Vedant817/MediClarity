import { NextResponse } from "next/server";
import { auth, currentUser } from "@clerk/nextjs/server";
import { serverEnv } from "@/lib/env";
import { hashClerkUserId, profileCookieHeader, type ProfileSnapshot } from "@/lib/profile-snapshot";

// POST: materialize (or refresh) the display-profile snapshot cookie
// from the server-side Clerk user. Called by ProfileSnapshotRefresher
// when the cookie is absent — off every render path (ADR-0028). The
// cookie is httpOnly display data; it never authorises anything.
export async function POST() {
  const { userId } = await auth();
  if (!userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  // Bound to the authenticated user (auth() is the source of truth):
  // readers reject this cookie for any other account in the browser.
  let snapshot: ProfileSnapshot = {
    userIdHash: hashClerkUserId(userId),
    firstName: null,
    fullName: null,
    imageUrl: null,
    primaryEmail: null,
    primaryPhone: null,
    createdAt: null,
  };
  try {
    const user = await currentUser();
    if (user) {
      snapshot = {
        userIdHash: hashClerkUserId(userId),
        firstName: user.firstName ?? null,
        fullName: user.fullName ?? null,
        imageUrl: user.imageUrl ?? null,
        primaryEmail: user.primaryEmailAddress?.emailAddress ?? null,
        primaryPhone: user.primaryPhoneNumber?.phoneNumber ?? null,
        createdAt: user.createdAt ? new Date(user.createdAt).toISOString() : null,
      };
    }
  } catch {
    // Degrade to an empty snapshot (still sets the cookie so the
    // refresher does not loop on every navigation).
  }

  const response = NextResponse.json({ ok: true });
  response.headers.append(
    "Set-Cookie",
    profileCookieHeader(snapshot, serverEnv.NODE_ENV === "production"),
  );
  return response;
}
