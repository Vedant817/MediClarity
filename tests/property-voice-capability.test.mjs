// Property tests for the voice capability contract (fix(voice) f2ef657's
// repo-side surface): a capability verifies only for its exact claims, its
// lifetime, and its secret; arbitrary input never throws.
import assert from "node:assert/strict";
import { test } from "node:test";
import fc from "fast-check";

import { createVoiceCapability, verifyVoiceCapability } from "../src/lib/voice-auth.ts";
import { VOICE_LANGUAGES } from "../src/config/voice-languages.ts";

process.env.VOICE_CAPABILITY_SECRET = "v".repeat(40);
const NOW = new Date("2026-01-01T00:00:00.000Z");

const text = fc.string({ minLength: 1, maxLength: 40 });
const locale = fc.constantFrom(...VOICE_LANGUAGES.map((language) => language.locale));

test("a capability verifies to exactly the claims it was minted with", () => {
  fc.assert(
    fc.property(text, text, locale, (userId, sessionId, chosen) => {
      const { token, claims } = createVoiceCapability(userId, sessionId, chosen, NOW);
      const verified = verifyVoiceCapability(token, new Date(NOW.getTime() + 1_000));
      assert.ok(verified);
      assert.equal(verified.sub, userId);
      assert.equal(verified.sid, sessionId);
      assert.equal(verified.locale, chosen);
      assert.equal(verified.jti, claims.jti);
    }),
    { numRuns: 100 },
  );
});

test("a capability expires exactly at its exp and never before", () => {
  fc.assert(
    fc.property(text, text, (userId, sessionId) => {
      const { token, claims } = createVoiceCapability(userId, sessionId, "en-IN", NOW);
      assert.ok(verifyVoiceCapability(token, new Date((claims.exp - 1) * 1000)));
      assert.equal(verifyVoiceCapability(token, new Date(claims.exp * 1000)), null);
      assert.equal(verifyVoiceCapability(token, new Date((claims.exp + 60) * 1000)), null);
    }),
    { numRuns: 50 },
  );
});

test("any tampering with the token is rejected", () => {
  fc.assert(
    fc.property(text, text, fc.nat(), (userId, sessionId, rawIndex) => {
      const { token } = createVoiceCapability(userId, sessionId, "en-IN", NOW);
      const parts = token.split(".");
      const segment = rawIndex % 3;
      const characters = [...parts[segment]];
      const position = rawIndex % characters.length;
      characters[position] = characters[position] === "A" ? "B" : "A";
      parts[segment] = characters.join("");
      assert.equal(verifyVoiceCapability(parts.join("."), new Date(NOW.getTime() + 1_000)), null);
    }),
    { numRuns: 100 },
  );
});

test("arbitrary input never throws", () => {
  fc.assert(
    fc.property(fc.string(), (junk) => {
      assert.equal(verifyVoiceCapability(junk, NOW), null);
    }),
    { numRuns: 200 },
  );
});

test("minting requires an identity", () => {
  assert.throws(() => createVoiceCapability("", "session", "en-IN", NOW));
  assert.throws(() => createVoiceCapability("user", "", "en-IN", NOW));
});
