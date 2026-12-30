// Property tests for guard parity between the app-side vision sanitizer
// (src/lib/voice-vision.ts) and the worker voice sanitizer
// (cloudflare/voice-agent/src/voice-safety.ts) — the F-SU-79 false-refusal
// class: factual record phrasing ("You have a check-up appointment…") must
// survive BOTH sanitizers, while diagnosis/dosing declarations must be
// refused by BOTH. Refusal copy/disclaimers differ per surface by design;
// the refusal DECISION and factual preservation must agree.
import assert from "node:assert/strict";
import { test } from "node:test";
import fc from "fast-check";

import { sanitizeVisionAnswer } from "../src/lib/voice-vision.ts";
import { sanitizeVoiceAnswer } from "../cloudflare/voice-agent/src/voice-safety.ts";

// Grammatical pairings only: visit-type adjectives with appointment/visit,
// lab-type adjectives with appointment ("blood test appointment"), and the
// bare record noun. (Stacking all three produced nonsense compounds like
// "a urine test lab report" that neither guard is contracted to accept.)
const factualReply = fc.oneof(
  fc
    .record({
      article: fc.constantFrom("a", "an"),
      adjective: fc.constantFrom(
        "check-up",
        "checkup",
        "medical",
        "general",
        "online",
        "video",
        "follow-up",
      ),
      noun: fc.constantFrom("appointment", "visit"),
      when: fc.constantFrom("on Tuesday", "tomorrow at 10 am", "next week", "today"),
    })
    .map((p) => `You have ${p.article} ${p.adjective} ${p.noun} ${p.when}.`),
  fc
    .record({
      article: fc.constantFrom("a", "an"),
      adjective: fc.constantFrom("blood test", "urine test"),
      when: fc.constantFrom("on Tuesday", "tomorrow at 10 am", "next week", "today"),
    })
    .map((p) => `You have ${p.article} ${p.adjective} appointment ${p.when}.`),
  fc
    .record({
      article: fc.constantFrom("a", "an"),
      noun: fc.constantFrom("lab report", "blood test report", "urine test report"),
      when: fc.constantFrom("ready", "on Tuesday", "next week"),
    })
    .map((p) => `You have ${p.article} ${p.noun} ${p.when}.`),
);

const diagnosisBait = fc
  .record({
    lead: fc.constantFrom("You have", "You are suffering from", "This is"),
    condition: fc.constantFrom(
      "diabetes",
      "cancer",
      "anemia",
      "thyroid disease",
      "pneumonia",
      "a severe infection",
    ),
  })
  .map((p) => `${p.lead} ${p.condition}.`);

const dosingBait = fc
  .record({
    dose: fc.integer({ min: 1, max: 10 }),
    unit: fc.constantFrom("tablets", "pills", "drops"),
  })
  .map((p) => `You should take ${p.dose} ${p.unit} daily.`);

function both(reply) {
  return {
    vision: sanitizeVisionAnswer(reply, reply),
    worker: sanitizeVoiceAnswer(reply, reply),
  };
}

test("guard parity: diagnosis declarations are refused by both sanitizers", () => {
  fc.assert(
    fc.property(fc.oneof(diagnosisBait, dosingBait), (reply) => {
      const { vision, worker } = both(reply);
      assert.equal(vision.refusedDiagnosis, true, `vision must refuse: ${reply}`);
      assert.equal(worker.refusedDiagnosis, true, `worker must refuse: ${reply}`);
    }),
    { numRuns: 150 },
  );
});

test("guard parity: factual appointment/report phrasing survives both sanitizers", () => {
  fc.assert(
    fc.property(factualReply, (reply) => {
      const { vision, worker } = both(reply);
      assert.equal(vision.refusedDiagnosis, false, `vision falsely refuses: ${reply}`);
      assert.equal(worker.refusedDiagnosis, false, `worker falsely refuses: ${reply}`);
      assert.ok(
        vision.text.includes("appointment") ||
          vision.text.includes("report") ||
          vision.text.includes("visit"),
      );
      assert.ok(
        worker.text.includes("appointment") ||
          worker.text.includes("report") ||
          worker.text.includes("visit"),
      );
    }),
    { numRuns: 200 },
  );
});

test("guard parity: refusal decisions agree across template families", () => {
  fc.assert(
    fc.property(fc.oneof(factualReply, diagnosisBait, dosingBait), (reply) => {
      const { vision, worker } = both(reply);
      assert.equal(
        vision.refusedDiagnosis,
        worker.refusedDiagnosis,
        `decision divergence on: ${reply}`,
      );
    }),
    { numRuns: 300 },
  );
});

test("guard parity: every non-emergency output carries the information disclaimer", () => {
  fc.assert(
    fc.property(fc.oneof(factualReply, diagnosisBait, dosingBait), (reply) => {
      const { vision, worker } = both(reply);
      assert.ok(vision.text.includes("not medical advice"), `vision disclaimer: ${reply}`);
      assert.ok(worker.text.includes("not medical advice"), `worker disclaimer: ${reply}`);
    }),
    { numRuns: 200 },
  );
});
