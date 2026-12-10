// P6 T6.4: signed, stateless unsubscribe tokens.
//
// The token carries the reminder id and an HMAC over it, so the unsubscribe
// route needs no session and no stored token. Without a configured secret no
// token can be minted, and the sweep refuses to send an email that would have
// no working unsubscribe link.

import { createHmac, timingSafeEqual } from "node:crypto";

function signature(reminderId: string, secret: string): string {
  return createHmac("sha256", secret).update(`unsubscribe:${reminderId}`).digest("base64url");
}

export function signUnsubscribe(reminderId: string, secret: string): string {
  return `${reminderId}.${signature(reminderId, secret)}`;
}

/** The reminder id when the token is authentic, otherwise null. */
export function verifyUnsubscribe(token: string, secret: string): string | null {
  const separator = token.lastIndexOf(".");
  if (separator <= 0 || separator === token.length - 1) return null;
  const reminderId = token.slice(0, separator);
  if (!/^[a-f0-9]{24}$/i.test(reminderId)) return null;
  const expected = signature(reminderId, secret);
  const given = token.slice(separator + 1);
  const expectedBytes = Buffer.from(expected);
  const givenBytes = Buffer.from(given);
  if (expectedBytes.length !== givenBytes.length) return null;
  return timingSafeEqual(expectedBytes, givenBytes) ? reminderId : null;
}
