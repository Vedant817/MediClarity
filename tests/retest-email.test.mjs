// P6 T6.4 -- the reminder email and the unsubscribe token.
import assert from "node:assert/strict";
import { test } from "node:test";

import { retestEmail } from "../src/lib/retest-email.ts";
import { signUnsubscribe, verifyUnsubscribe } from "../src/lib/reminder-token.ts";

const appUrl = "https://app.example.test";
const unsubscribeUrl = `${appUrl}/api/reminders/unsubscribe?token=abc`;

test("the reminder email carries no results, values or test names", () => {
  const email = retestEmail({ appUrl, unsubscribeUrl });
  const content = `${email.subject}\n${email.text}\n${email.html}`;
  for (const phi of [
    "HbA1c",
    "Glucose",
    "TSH",
    "Creatinine",
    "Diabetes",
    "Thyroid",
    "7.9",
    "mg/dL",
  ]) {
    assert.ok(!content.includes(phi), `email leaked ${phi}`);
  }
  assert.match(email.subject, /retest you scheduled/i);
  assert.ok(!/\d/.test(email.subject), "no values in the subject");
});

test("the email links back to the app and to a working unsubscribe", () => {
  const email = retestEmail({ appUrl, unsubscribeUrl });
  for (const link of [
    `${appUrl}/dashboard/trends`,
    `${appUrl}/dashboard/reminders`,
    unsubscribeUrl,
  ]) {
    assert.ok(email.text.includes(link), link);
    assert.ok(email.html.includes(link), link);
  }
  assert.match(email.text, /information only and not medical advice/i);
  assert.match(email.text, /your doctor can advise how often to retest/i);
});

test("unsubscribe tokens round-trip and reject tampering", () => {
  const secret = "s".repeat(32);
  const id = "0123456789abcdef01234567";
  const token = signUnsubscribe(id, secret);
  assert.equal(verifyUnsubscribe(token, secret), id);

  // A different secret, a changed id and a changed signature all fail.
  assert.equal(verifyUnsubscribe(token, "t".repeat(32)), null);
  assert.equal(verifyUnsubscribe(token.replace(id, "0123456789abcdef01234568"), secret), null);
  const [idPart, signature] = token.split(".");
  const flipped = signature.slice(0, -1) + (signature.endsWith("A") ? "B" : "A");
  assert.equal(verifyUnsubscribe(`${idPart}.${flipped}`, secret), null);

  for (const malformed of ["", "no-dot", ".abc", `${id}.`, "not-an-id.signature", "a.b.c"]) {
    assert.equal(verifyUnsubscribe(malformed, secret), null, malformed);
  }
});
