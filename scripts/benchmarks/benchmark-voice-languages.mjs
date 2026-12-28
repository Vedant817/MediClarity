// Voice-language selection benchmark: exact preference vs prefix vs
// preference-or-locale.
//
//   node --experimental-strip-types scripts/benchmarks/benchmark-voice-languages.mjs
//
// Inputs are what clients actually send: preference codes ("hi"), locale
// strings ("hi-IN", case variants), near misses ("hinglish", "en-US") and
// garbage. Ground truth is the language the user meant; anything ambiguous is
// English. A policy is scored on how often it returns that.

import fc from "fast-check";
import { VOICE_LANGUAGES } from "../../src/config/voice-languages.ts";

const DEFAULT = "en-IN";
const byPreference = (value) =>
  VOICE_LANGUAGES.find((language) => language.preference === value)?.locale ?? null;
const byLocale = (value) =>
  VOICE_LANGUAGES.find((language) => language.locale.toLowerCase() === value)?.locale ?? null;
const byPrefix = (value) =>
  VOICE_LANGUAGES.find((language) => value.startsWith(language.preference))?.locale ?? null;

const input = fc.oneof(
  fc.constantFrom(...VOICE_LANGUAGES.map((language) => language.preference)),
  fc.constantFrom(...VOICE_LANGUAGES.map((language) => language.locale)),
  fc.constantFrom(...VOICE_LANGUAGES.map((language) => language.locale.toUpperCase())),
  fc.constantFrom("hinglish", "en-US", "hi-IN-x", "pa", "xx", "", "  ", "Hindi"),
);
const samples = fc.sample(input, 500);

function truth(value) {
  const normalized = value.trim().toLowerCase();
  return byPreference(normalized) ?? byLocale(normalized) ?? DEFAULT;
}

const policies = [
  ["exact preference only (previous)", (value) => byPreference(value) ?? DEFAULT],
  ["prefix match", (value) => byPrefix(value) ?? DEFAULT],
  [
    "preference or locale (in-house)",
    (value) => {
      const normalized = value.trim().toLowerCase();
      return byPreference(normalized) ?? byLocale(normalized) ?? DEFAULT;
    },
  ],
];

console.table(
  policies.map(([name, policy]) => {
    const wrong = samples.filter((value) => policy(value) !== truth(value));
    return {
      policy: name,
      correct: `${samples.length - wrong.length}/${samples.length}`,
      examples:
        [
          ...new Set(
            wrong
              .slice(0, 3)
              .map(
                (value) => `${JSON.stringify(value)} -> ${policy(value)} (wanted ${truth(value)})`,
              ),
          ),
        ].join("; ") || "-",
      decision: name.includes("in-house") ? "KEEP" : "DISCARD",
    };
  }),
);
