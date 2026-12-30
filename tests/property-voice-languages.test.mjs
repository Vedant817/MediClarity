// Properties of the voice-language mapping: total, injective, exact.
import assert from "node:assert/strict";
import { test } from "node:test";
import fc from "fast-check";

import {
  isVoiceLocale,
  VOICE_LANGUAGES,
  voiceLocaleForPreference,
} from "../src/config/voice-languages.ts";

test("every preference maps to a declared locale", () => {
  for (const language of VOICE_LANGUAGES) {
    const locale = voiceLocaleForPreference(language.preference);
    assert.equal(locale, language.locale);
    assert.equal(isVoiceLocale(locale), true);
  }
  // The mapping is a bijection: no duplicate preferences or locales.
  assert.equal(new Set(VOICE_LANGUAGES.map((l) => l.preference)).size, VOICE_LANGUAGES.length);
  assert.equal(new Set(VOICE_LANGUAGES.map((l) => l.locale)).size, VOICE_LANGUAGES.length);
});

test("a locale-shaped value resolves to itself, any case", () => {
  for (const language of VOICE_LANGUAGES) {
    assert.equal(voiceLocaleForPreference(language.locale), language.locale);
    assert.equal(voiceLocaleForPreference(language.locale.toUpperCase()), language.locale);
    assert.equal(voiceLocaleForPreference(` ${language.preference} `), language.locale);
  }
});

test("near misses and garbage fall back to English", () => {
  for (const value of ["hinglish", "en-US", "hi-IN-x", "xx", "", "   ", "Hindi", null, 42, {}]) {
    assert.equal(voiceLocaleForPreference(value), "en-IN", String(value));
  }
});

test("isVoiceLocale accepts exactly the declared locales", () => {
  fc.assert(
    fc.property(fc.string({ maxLength: 30 }), (value) => {
      const declared = VOICE_LANGUAGES.some((language) => language.locale === value);
      assert.equal(isVoiceLocale(value), declared);
    }),
    { numRuns: 300 },
  );
  for (const value of [null, undefined, 42, ["hi-IN"]]) assert.equal(isVoiceLocale(value), false);
});
