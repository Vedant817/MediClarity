// Display-profile snapshot cookie codec (ADR-0028): round-trip fidelity
// and fail-closed parsing (any malformed/tampered value -> null, never
// a partially-trusted profile).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  serializeProfileSnapshot,
  parseProfileSnapshot,
  profileCookieHeader,
  hashClerkUserId,
  profileSnapshotMatchesUser,
  PROFILE_COOKIE_NAME,
} from "../src/lib/profile-snapshot.ts";

const SAMPLE = {
  userIdHash: hashClerkUserId("user_e2e"),
  firstName: "E2E",
  fullName: "E2E User",
  imageUrl: "https://img.clerk.com/avatar.png",
  primaryEmail: "e2e@example.com",
  primaryPhone: "+919999999999",
  createdAt: "2026-01-02T03:04:05.000Z",
};

test("round-trip preserves all fields", () => {
  const encoded = serializeProfileSnapshot(SAMPLE);
  assert.deepEqual(parseProfileSnapshot(encoded), SAMPLE);
});

test("null fields survive the round-trip", () => {
  const empty = {
    userIdHash: null,
    firstName: null,
    fullName: null,
    imageUrl: null,
    primaryEmail: null,
    primaryPhone: null,
    createdAt: null,
  };
  assert.deepEqual(parseProfileSnapshot(serializeProfileSnapshot(empty)), empty);
});

test("malformed values parse to null, never throw", () => {
  assert.equal(parseProfileSnapshot(undefined), null);
  assert.equal(parseProfileSnapshot(null), null);
  assert.equal(parseProfileSnapshot(""), null);
  assert.equal(parseProfileSnapshot("not-base64!!!"), null);
  assert.equal(parseProfileSnapshot(Buffer.from("[]").toString("base64url")), null);
  assert.equal(parseProfileSnapshot(Buffer.from('"str"').toString("base64url")), null);
  assert.equal(
    parseProfileSnapshot(Buffer.from('{"firstName":42}').toString("base64url"))?.firstName,
    null,
  );
});

test("invalid createdAt is dropped, other fields kept", () => {
  const parsed = parseProfileSnapshot(
    serializeProfileSnapshot({ ...SAMPLE, createdAt: "not-a-date" }),
  );
  assert.equal(parsed?.createdAt, null);
  assert.equal(parsed?.firstName, "E2E");
});

test("overlong fields are truncated, not kept whole", () => {
  const parsed = parseProfileSnapshot(
    serializeProfileSnapshot({ ...SAMPLE, firstName: "x".repeat(5000) }),
  );
  assert.equal(parsed?.firstName.length, 512);
});

test("snapshot is bound to its account only (stale cross-account cookie rejected)", () => {
  // Minted for user_e2e: matches that user, never a second account
  // signing in later in the same browser profile.
  assert.equal(
    profileSnapshotMatchesUser(parseProfileSnapshot(serializeProfileSnapshot(SAMPLE)), "user_e2e"),
    true,
  );
  assert.equal(
    profileSnapshotMatchesUser(
      parseProfileSnapshot(serializeProfileSnapshot(SAMPLE)),
      "user_other",
    ),
    false,
  );
  // Hash is stable per user and differs across users; raw id never stored.
  assert.equal(hashClerkUserId("user_e2e"), hashClerkUserId("user_e2e"));
  assert.notEqual(hashClerkUserId("user_e2e"), hashClerkUserId("user_other"));
  assert.notEqual(hashClerkUserId("user_e2e"), "user_e2e");
});

test("legacy unbound cookie (no hash) never matches any user", () => {
  const legacy = Buffer.from(
    JSON.stringify({ firstName: "QA Wave1", fullName: "QA Wave1 User" }),
    "utf8",
  ).toString("base64url");
  const parsed = parseProfileSnapshot(legacy);
  assert.equal(parsed?.userIdHash, null);
  assert.equal(profileSnapshotMatchesUser(parsed, "user_e2e"), false);
  assert.equal(profileSnapshotMatchesUser(parsed, "user_other"), false);
  assert.equal(profileSnapshotMatchesUser(null, "user_e2e"), false);
});

test("cookie header carries flags and round-trips", () => {
  const header = profileCookieHeader(SAMPLE, true);
  assert.ok(header.startsWith(`${PROFILE_COOKIE_NAME}=`));
  assert.match(header, /HttpOnly/);
  assert.match(header, /SameSite=Lax/);
  assert.match(header, /Secure/);
  assert.match(header, /Max-Age=604800/);
  const value = header.split(";")[0].slice(PROFILE_COOKIE_NAME.length + 1);
  assert.deepEqual(parseProfileSnapshot(value), SAMPLE);
  const insecure = profileCookieHeader(SAMPLE, false);
  assert.doesNotMatch(insecure, /Secure/);
});
