// Property tests for the post-login redirect: it can only ever return a
// same-origin app path, never an external destination.
import assert from "node:assert/strict";
import { test } from "node:test";
import fc from "fast-check";

import { safeRedirectTarget } from "../src/lib/redirect.ts";

function isSameOriginPath(value) {
  return (
    value.startsWith("/") &&
    !value.startsWith("//") &&
    !value.includes("\\") &&
    !/^[a-z]+:/i.test(value)
  );
}

test("the result is always a same-origin path", () => {
  fc.assert(
    fc.property(fc.string({ maxLength: 200 }), (value) => {
      const target = safeRedirectTarget(value);
      assert.ok(isSameOriginPath(target), target);
      if (target !== "/dashboard") assert.equal(target, value);
    }),
    { numRuns: 500 },
  );
});

test("ordinary app paths pass through unchanged", () => {
  const safePath = fc
    .array(fc.constantFrom("dashboard", "pricing", "reports", "settings", "api-keys", "trends"), {
      maxLength: 4,
    })
    .map((segments) => `/${segments.join("/")}`);
  fc.assert(
    fc.property(safePath, (path) => {
      assert.equal(safeRedirectTarget(path), path);
    }),
    { numRuns: 200 },
  );
});

test("every known open-redirect shape falls back", () => {
  for (const value of [
    null,
    undefined,
    "",
    "//evil.example",
    "https://evil.example",
    "http://evil.example",
    "javascript:alert(1)",
    "\\\\evil.example",
    "/\\evil.example",
    "dashboard",
    " /pricing",
  ]) {
    assert.equal(safeRedirectTarget(value), "/dashboard", String(value));
  }
});
