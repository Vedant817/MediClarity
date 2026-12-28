import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";

import {
  SecretEgressBlockedError,
  assertNoSecretsInEgress,
  isValidAadhaarNumber,
  keyedEgressDigest,
  scrubForExternalApi,
} from "../src/server/security/egress-guard.ts";

// Synthetic Verhoeff-valid 12-digit test number (not a real Aadhaar).
// Computed deterministically: base "23412341234" + Verhoeff check digit.
const VERHOEFF_D = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
  [1, 2, 3, 4, 0, 6, 7, 8, 9, 5],
  [2, 3, 4, 0, 1, 7, 8, 9, 5, 6],
  [3, 4, 0, 1, 2, 8, 9, 5, 6, 7],
  [4, 0, 1, 2, 3, 9, 5, 6, 7, 8],
  [5, 9, 8, 7, 6, 0, 4, 3, 2, 1],
  [6, 5, 9, 8, 7, 1, 0, 4, 3, 2],
  [7, 6, 5, 9, 8, 2, 1, 0, 4, 3],
  [8, 7, 6, 5, 9, 3, 2, 1, 0, 4],
  [9, 8, 7, 6, 5, 4, 3, 2, 1, 0],
];
const VERHOEFF_P = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
  [1, 5, 7, 6, 2, 8, 3, 0, 9, 4],
  [5, 8, 0, 3, 7, 9, 6, 1, 4, 2],
  [8, 9, 1, 6, 0, 4, 3, 5, 2, 7],
  [9, 4, 5, 3, 1, 2, 6, 8, 7, 0],
  [4, 2, 8, 6, 5, 7, 3, 9, 0, 1],
  [2, 7, 9, 3, 8, 0, 6, 4, 1, 5],
  [7, 0, 4, 6, 9, 1, 3, 2, 5, 8],
];
const VERHOEFF_INV = [0, 4, 3, 2, 1, 5, 6, 7, 8, 9];
function makeValidAadhaar(first11) {
  let c = 0;
  for (let i = 0; i < first11.length; i += 1) {
    c = VERHOEFF_D[c][VERHOEFF_P[(i + 1) % 8][Number(first11[first11.length - 1 - i])]];
  }
  return `${first11}${VERHOEFF_INV[c]}`;
}

test("isValidAadhaarNumber accepts Verhoeff-valid 12-digit numbers and rejects invalid/lab IDs", () => {
  const valid = makeValidAadhaar("23412341234");
  assert.equal(isValidAadhaarNumber(valid), true);
  assert.equal(
    isValidAadhaarNumber(`${valid.slice(0, 4)} ${valid.slice(4, 8)} ${valid.slice(8)}`),
    true,
  );
  assert.equal(isValidAadhaarNumber("012345678901"), false); // leading 0 disallowed
  const flipped = `${valid.slice(0, 11)}${(Number(valid[11]) + 1) % 10}`;
  assert.equal(isValidAadhaarNumber(flipped), false);
});

test("scrubForExternalApi replaces PII with ephemeral placeholders and restores cleanly in memory", () => {
  const validAadhaar = makeValidAadhaar("23412341234");
  const spacedAadhaar = `${validAadhaar.slice(0, 4)} ${validAadhaar.slice(4, 8)} ${validAadhaar.slice(8)}`;
  const raw = [
    "Patient: Asha Verma, DOB: 1989-04-12",
    "Email: asha.verma@example.org, Mobile: +91 98765 43210",
    `ABHA: 12-3456-7890-1234, Aadhaar: ${spacedAadhaar}, PAN: ABCDE1234F`,
    "HbA1c: 6.4% (lab ref 4.0-5.6%), Order ID: 999988887777",
  ].join("\n");

  const scrubbed = scrubForExternalApi(raw, { names: ["Asha Verma"] });
  assert.equal(scrubbed.sanitizedText.includes("Asha"), false);
  assert.equal(scrubbed.sanitizedText.includes("Verma"), false);
  assert.equal(scrubbed.sanitizedText.includes("asha.verma@example.org"), false);
  assert.equal(scrubbed.sanitizedText.includes("98765"), false);
  assert.equal(scrubbed.sanitizedText.includes("12-3456-7890-1234"), false);
  assert.equal(scrubbed.sanitizedText.includes(spacedAadhaar), false);
  assert.equal(scrubbed.sanitizedText.includes("ABCDE1234F"), false);
  assert.equal(scrubbed.sanitizedText.includes("1989-04-12"), false);
  // Preserves clinical value!
  assert.ok(scrubbed.sanitizedText.includes("HbA1c: 6.4%"));
  // Non-Verhoeff 12-digit order ID is not misclassified as Aadhaar.
  if (!isValidAadhaarNumber("999988887777")) {
    assert.ok(scrubbed.sanitizedText.includes("999988887777"));
  }
  assert.equal(scrubbed.restore(scrubbed.sanitizedText), raw);
});

test("assertNoSecretsInEgress blocks credentials without echoing them", () => {
  const cases = [
    ["stripe_or_openai_secret", `sk_${"test"}_${"a".repeat(24)}`],
    ["groq_api_key", `gsk_${"b".repeat(24)}`],
    ["resend_api_key", `re_${"c".repeat(24)}`],
    ["aws_access_key_id", `AKIA${"1".repeat(16)}`],
    ["mongo_uri_credentials", "mongodb+srv://user:pass@cluster.example.net/db"],
    ["pem_private_key", "-----BEGIN RSA PRIVATE KEY-----\nabc"],
    [
      "jwt_token",
      [
        Buffer.from('{"alg":"HS256"}').toString("base64url"),
        Buffer.from('{"sub":"demo-user"}').toString("base64url"),
        "sigPLACEHOLDER_123456",
      ].join("."),
    ],
  ];
  for (const [expectedRule, value] of cases) {
    assert.throws(
      () => assertNoSecretsInEgress(`payload ${value}`),
      (err) => {
        assert.ok(err instanceof SecretEgressBlockedError);
        assert.equal(err.ruleId, expectedRule);
        assert.equal(err.message.includes(value), false);
        return true;
      },
    );
  }
});

test("keyedEgressDigest requires a secret key and emits deterministic HMAC digests", () => {
  const key = randomBytes(24).toString("hex");
  const d1 = keyedEgressDigest("user@example.org", key, "email");
  const d2 = keyedEgressDigest("user@example.org", key, "email");
  const d3 = keyedEgressDigest("other@example.org", key, "email");
  assert.equal(d1, d2);
  assert.notEqual(d1, d3);
  assert.match(d1, /^hmac:email:[0-9a-f]{24}$/);
  assert.throws(() => keyedEgressDigest("x", "short"));
});
