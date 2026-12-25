// Display-profile snapshot cookie codec (ADR-0028): round-trip fidelity
// and fail-closed parsing (any malformed/tampered value -> null, never
// a partially-trusted profile).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  serializeProfileSnapshot,
  parseProfileSnapshot,
  profileCookieHeader,
  PROFILE_COOKIE_NAME,
} from "../src/lib/profile-snapshot.ts";

const SAMPLE = {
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
