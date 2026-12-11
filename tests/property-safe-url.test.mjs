// Property tests for the address classifier behind the SSRF guard.
import assert from "node:assert/strict";
import { test } from "node:test";
import fc from "fast-check";

import { isNonPublicAddress } from "../src/lib/safe-url.ts";

const octet = fc.integer({ min: 0, max: 255 });

test("every documented non-public range is refused", () => {
  fc.assert(
    fc.property(
      fc.oneof(
        fc.tuple(fc.constant(10), octet, octet, octet),
        fc.tuple(fc.constant(172), fc.integer({ min: 16, max: 31 }), octet, octet),
        fc.tuple(fc.constant(192), fc.constant(168), octet, octet),
        fc.tuple(fc.constant(169), fc.constant(254), octet, octet),
        fc.tuple(fc.constant(100), fc.integer({ min: 64, max: 127 }), octet, octet),
        fc.tuple(fc.constant(127), octet, octet, octet),
      ),
      (parts) => assert.equal(isNonPublicAddress(parts.join(".")), true, parts.join(".")),
    ),
    { numRuns: 300 },
  );
});

test("representative public addresses pass", () => {
  for (const address of [
    "8.8.8.8",
    "1.1.1.1",
    "93.184.216.34",
    "2001:4860:4860::8888",
    "2606:4700::1111",
    "::ffff:8.8.8.8",
  ]) {
    assert.equal(isNonPublicAddress(address), false, address);
  }
});

test("IPv6 loopback, link-local and unique-local are refused", () => {
  for (const address of ["::1", "::", "fe80::1", "fc00::1", "fd12:3456::1", "::ffff:127.0.0.1"]) {
    assert.equal(isNonPublicAddress(address), true, address);
  }
});

test("arbitrary strings are classified conservatively, never throwing", () => {
  fc.assert(
    fc.property(fc.string({ maxLength: 80 }), (value) => {
      const result = isNonPublicAddress(value);
      assert.equal(typeof result, "boolean");
      // Anything that is not a valid IP is treated as unsafe.
      if (!/^[0-9a-f:.%]+$/i.test(value)) assert.equal(result, true, value);
    }),
    { numRuns: 300 },
  );
});
