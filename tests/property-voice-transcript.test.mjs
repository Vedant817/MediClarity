// Property tests for the voice worker's pure transcript modules. They are
// imported directly: both files are dependency-free, so no worker runtime is
// needed.
import assert from "node:assert/strict";
import { test } from "node:test";
import fc from "fast-check";

import {
  cleanVoiceTranscript,
  isHallucinatedLabDump,
  isPlausibleSpokenRequest,
  looksLikeWordSalad,
  pcm16Rms,
  spokenRequestScore,
} from "../cloudflare/voice-agent/src/transcript-filter.ts";
import {
  buildTranscriptRepairPrompt,
  extractRepairJson,
  parseRepairedTranscript,
  recoverReportPrecautionRequest,
} from "../cloudflare/voice-agent/src/transcript-repair.ts";

const text = fc.string({ maxLength: 300 });

test("cleaning is idempotent and bounded, and never throws", () => {
  fc.assert(
    fc.property(text, (value) => {
      const once = cleanVoiceTranscript(value);
      if (once === null) return;
      assert.equal(once, once.trim());
      assert.ok(once.length > 0 && once.length <= 2000);
      assert.equal(cleanVoiceTranscript(once), once);
    }),
    { numRuns: 300 },
  );
});

test("the filters and the score never throw and stay consistent", () => {
  fc.assert(
    fc.property(text, (value) => {
      assert.equal(typeof isHallucinatedLabDump(value), "boolean");
      assert.equal(typeof looksLikeWordSalad(value), "boolean");
      const score = spokenRequestScore(value);
      assert.ok(Number.isFinite(score) && score >= 0);
      assert.equal(isPlausibleSpokenRequest(value), score >= 4);
    }),
    { numRuns: 300 },
  );
});

test("ordinary spoken requests are kept", () => {
  // A request names something the assistant can act on.
  const request = fc
    .tuple(
      fc.constantFrom("report", "result", "hemoglobin", "thyroid", "medication", "appointment"),
      fc.array(fc.constantFrom("what", "is", "my", "last", "please", "explain", "about"), {
        maxLength: 5,
      }),
    )
    .map(([intent, words]) => `${words.join(" ")} ${intent}?`.trim());
  fc.assert(
    fc.property(request, (value) => {
      assert.equal(cleanVoiceTranscript(value), value);
      assert.equal(isPlausibleSpokenRequest(value), true, value);
    }),
    { numRuns: 100 },
  );
});

test("PCM RMS is bounded, zero for silence, and safe on odd lengths", () => {
  fc.assert(
    fc.property(fc.integer({ min: 0, max: 64 }), (bytes) => {
      const buffer = new ArrayBuffer(bytes);
      const view = new Int8Array(buffer);
      for (let index = 0; index < bytes; index += 1) view[index] = (index * 37) % 128;
      const rms = pcm16Rms(buffer);
      assert.ok(Number.isFinite(rms) && rms >= 0 && rms <= 1);
    }),
    { numRuns: 100 },
  );
  assert.equal(pcm16Rms(new ArrayBuffer(64)), 0);
  assert.equal(pcm16Rms(new ArrayBuffer(0)), 0);
});

test("repair JSON round-trips and is always bounded", () => {
  fc.assert(
    fc.property(fc.string({ maxLength: 200 }), fc.boolean(), (cleaned, confident) => {
      const raw = JSON.stringify({ cleaned, confident });
      const extracted = extractRepairJson(raw);
      const parsed = parseRepairedTranscript({ cleaned, confident });
      assert.deepEqual(extracted, parsed);
      if (extracted) {
        assert.ok(extracted.cleaned.length > 0 && extracted.cleaned.length <= 500);
        assert.equal(extracted.confident, confident);
      }
    }),
    { numRuns: 200 },
  );
  fc.assert(
    fc.property(text, (junk) => {
      assert.doesNotThrow(() => extractRepairJson(junk));
      assert.equal(parseRepairedTranscript(junk), null);
    }),
    { numRuns: 200 },
  );
});

test("the repair prompt is deterministic, bounded and names its keyterms", () => {
  fc.assert(
    fc.property(fc.array(fc.stringMatching(/^[a-z]{3,10}$/), { maxLength: 30 }), (keyterms) => {
      const prompt = buildTranscriptRepairPrompt(keyterms);
      assert.equal(buildTranscriptRepairPrompt(keyterms), prompt);
      assert.ok(prompt.length < 4000);
      for (const term of keyterms.slice(0, 24)) assert.ok(prompt.includes(term), term);
    }),
    { numRuns: 100 },
  );
});

test("precaution recovery only fires on report-and-precaution text", () => {
  fc.assert(
    fc.property(text, (value) => {
      const recovered = recoverReportPrecautionRequest(value);
      if (recovered !== null) {
        assert.match(
          recovered,
          /^(Based on my recent reports|Based on my last three or four reports), what precautions should I take\?$/,
        );
      }
      if (!/precaution/i.test(value)) assert.equal(recovered, null);
    }),
    { numRuns: 300 },
  );
});
