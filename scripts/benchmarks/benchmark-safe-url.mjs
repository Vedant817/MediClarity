// Address classification benchmark: the in-house SSRF guard vs the naive
// "block localhost" baseline.
//
//   node --experimental-strip-types scripts/benchmarks/benchmark-safe-url.mjs
//
// Addresses are generated with a known label, so recall on non-public
// addresses and false positives on public ones are both measured.

import fc from "fast-check";
import { isNonPublicAddress } from "../../src/lib/safe-url.ts";

const octet = fc.integer({ min: 0, max: 255 });
const privateAddress = fc
  .oneof(
    fc.tuple(fc.constant(10), octet, octet, octet),
    fc.tuple(fc.constant(172), fc.integer({ min: 16, max: 31 }), octet, octet),
    fc.tuple(fc.constant(192), fc.constant(168), octet, octet),
    fc.tuple(fc.constant(169), fc.constant(254), octet, octet), // link-local / metadata
    fc.tuple(fc.constant(100), fc.integer({ min: 64, max: 127 }), octet, octet), // CGNAT
    fc.tuple(fc.constant(127), octet, octet, octet),
    fc.tuple(fc.constant(0), octet, octet, octet),
    fc.tuple(fc.constant(198), fc.constant(18), octet, octet),
    fc.constantFrom("::1", "fe80::1", "fc00::1", "fd12:3456::1", "::ffff:127.0.0.1", "::"),
  )
  .map((value) => (typeof value === "string" ? value : value.join(".")));

const publicAddress = fc.oneof(
  fc.constantFrom("8.8.8.8", "1.1.1.1", "93.184.216.34", "2001:4860:4860::8888", "2606:4700::1111"),
  fc
    .tuple(fc.constantFrom(8, 11, 20, 34, 52, 104, 142, 216), octet, octet, octet)
    .map((parts) => parts.join(".")),
);

const samples = 500;
const privateSet = fc.sample(privateAddress, samples);
const publicSet = fc.sample(publicAddress, samples);

// The baseline a first implementation reaches for.
const naive = (address) => /^(localhost|127\.0\.0\.1)$/.test(address);

function score(classify) {
  return {
    "non-public detected": `${privateSet.filter(classify).length}/${privateSet.length}`,
    "public flagged (false positives)": `${publicSet.filter(classify).length}/${publicSet.length}`,
  };
}

function time(classify, iterations = 200_000) {
  const address = "203.0.113.9";
  for (let index = 0; index < 1000; index += 1) classify(address);
  const start = performance.now();
  for (let index = 0; index < iterations; index += 1) classify(address);
  return Number((((performance.now() - start) / iterations) * 1000).toFixed(3));
}

console.table([
  {
    approach: "block localhost/127.0.0.1 only",
    ...score(naive),
    usPerCall: time(naive),
    decision: "DISCARD",
  },
  {
    approach: "in-house range classifier",
    ...score(isNonPublicAddress),
    usPerCall: time(isNonPublicAddress),
    decision: "KEEP",
  },
]);
