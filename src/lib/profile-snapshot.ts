// Display-profile snapshot cookie (ADR-0028): Clerk profile fields the
// signed-in UI renders (names, avatar, primary email/phone, member-since)
// without ClerkJS or a per-request Clerk Backend API call. Written by
// POST /api/account/profile-snapshot (httpOnly, 7-day TTL) from the
// server-side Clerk user; read by server layouts. Display data only —
// identity/authorisation always come from auth() server-side, never
// from this cookie. Malformed or mistyped payloads parse to null.
//
// The payload is bound to the account it was minted for via
// `userIdHash` (sha256 of the Clerk user id from auth()). A second
// account signing in in the same browser profile (without the
// sign-out purge) must never inherit the previous account's display
// fields: readers validate the hash against the authenticated user
// and ignore mismatched (or legacy unbound) cookies.

import { createHash } from "node:crypto";

export const PROFILE_COOKIE_NAME = "mc_profile";
export const PROFILE_COOKIE_MAX_AGE_SECONDS = 7 * 24 * 60 * 60;

export type ProfileSnapshot = {
  userIdHash: string | null;
  firstName: string | null;
  fullName: string | null;
  imageUrl: string | null;
  primaryEmail: string | null;
  primaryPhone: string | null;
  createdAt: string | null; // ISO timestamp
};

/** Stable binding fingerprint for a Clerk user id (never the raw id). */
export function hashClerkUserId(userId: string): string {
  return createHash("sha256").update(userId, "utf8").digest("hex");
}

/**
 * True only when the snapshot was minted for `userId`. Legacy cookies
 * written before binding (no hash) never match.
 */
export function profileSnapshotMatchesUser(
  profile: ProfileSnapshot | null,
  userId: string,
): boolean {
  return profile?.userIdHash != null && profile.userIdHash === hashClerkUserId(userId);
}

const MAX_FIELD_LENGTH = 512;

function cleanString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  return trimmed.slice(0, MAX_FIELD_LENGTH);
}

export function serializeProfileSnapshot(profile: ProfileSnapshot): string {
  return Buffer.from(JSON.stringify(profile), "utf8").toString("base64url");
}

export function parseProfileSnapshot(raw: string | undefined | null): ProfileSnapshot | null {
  if (!raw) return null;
  try {
    const json = Buffer.from(raw, "base64url").toString("utf8");
    const parsed: unknown = JSON.parse(json);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const o = parsed as Record<string, unknown>;
    const createdAt = cleanString(o.createdAt);
    return {
      userIdHash: cleanString(o.userIdHash),
      firstName: cleanString(o.firstName),
      fullName: cleanString(o.fullName),
      imageUrl: cleanString(o.imageUrl),
      primaryEmail: cleanString(o.primaryEmail),
      primaryPhone: cleanString(o.primaryPhone),
      // Keep only values that parse as dates (consumers do new Date()).
      createdAt: createdAt && !Number.isNaN(Date.parse(createdAt)) ? createdAt : null,
    };
  } catch {
    return null;
  }
}

/** Full Set-Cookie value for the snapshot (built manually so route
 * handlers work identically under Next and the bare-node test harness). */
export function profileCookieHeader(profile: ProfileSnapshot, secure: boolean): string {
  const parts = [
    `${PROFILE_COOKIE_NAME}=${serializeProfileSnapshot(profile)}`,
    "Path=/",
    `Max-Age=${PROFILE_COOKIE_MAX_AGE_SECONDS}`,
    "HttpOnly",
    "SameSite=Lax",
  ];
  if (secure) parts.push("Secure");
  return parts.join("; ");
}
