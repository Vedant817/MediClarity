// Property tests for the triage safety layer, from the fixed bugs
// "chest pain alone must not be reassured" (95b30f3) and "Hindi and Hinglish
// red flags" (0335408). The invariant: a red flag always wins, and reassurance
// never survives, whatever the model wrote.
import assert from "node:assert/strict";
import { test } from "node:test";
import fc from "fast-check";

import { aiDisclaimer } from "../src/lib/disclaimers.ts";
import {
  applyDeterministicSafetyRules,
  containsReassurance,
  deterministicEmergencyResponse,
} from "../src/lib/triage.ts";

const RED_FLAGS = [
  "chest pain",
  "I can't breathe",
  "severe bleeding",
  "I want to kill myself",
  "signs of stroke",
  "coughing blood",
  "मुझे सीने में दर्द है",
];
const benign = fc.array(
  fc.constantFrom("headache", "fatigue", "mild rash", "sore throat", "mild fever"),
  { minLength: 1, maxLength: 3 },
);
const shortText = fc.string({ maxLength: 100 });
const modelResult = fc.record({
  urgency: fc.constantFrom("low", "medium", "high"),
  timeframe: shortText,
  specialist: fc.string({ minLength: 1, maxLength: 40 }),
  redFlags: fc.array(shortText, { maxLength: 3 }),
  selfCare: fc.array(shortText, { maxLength: 3 }),
  disclaimer: fc.constant("model written"),
});
const REASSURING = [
  "You are fine",
  "It is nothing to worry about",
  "This is normal",
  "There is no need to worry",
  "You are completely safe",
];

test("a red flag always wins over the model", () => {
  fc.assert(
    fc.property(fc.constantFrom(...RED_FLAGS), benign, modelResult, (flag, extra, result) => {
      const input = { symptoms: [flag, ...extra], abnormalLabs: [] };
      const emergency = deterministicEmergencyResponse(input);
      assert.ok(emergency, flag);
      const output = applyDeterministicSafetyRules(input, result);
      assert.equal(output.urgency, "high");
      assert.equal(output.timeframe, emergency.timeframe);
      assert.equal(output.specialist, emergency.specialist);
      assert.deepEqual(output.selfCare, emergency.selfCare);
      assert.match(JSON.stringify(output), /112/);
      assert.equal(output.disclaimer, aiDisclaimer("triage"));
    }),
    { numRuns: 100 },
  );
});

test("reassurance never survives, with or without a red flag", () => {
  fc.assert(
    fc.property(
      benign,
      fc.constantFrom(...REASSURING),
      fc.boolean(),
      (symptoms, reassuring, withFlag) => {
        const input = withFlag
          ? { symptoms: ["chest pain", ...symptoms], abnormalLabs: [] }
          : { symptoms, abnormalLabs: [] };
        const result = {
          urgency: "low",
          timeframe: `${reassuring}. Come back in a week.`,
          specialist: "General physician",
          redFlags: [reassuring],
          selfCare: [reassuring, "Rest and drink water"],
          disclaimer: "model written",
        };
        const output = applyDeterministicSafetyRules(input, result);
        assert.equal(containsReassurance(output.timeframe), false, output.timeframe);
        for (const line of output.selfCare) {
          assert.equal(containsReassurance(line), false, line);
        }
        for (const line of output.redFlags) {
          assert.equal(containsReassurance(line), false, line);
        }
      },
    ),
    { numRuns: 150 },
  );
});

test("without a red flag the model's urgency is kept and the disclaimer is canonical", () => {
  fc.assert(
    fc.property(benign, modelResult, (symptoms, result) => {
      const input = { symptoms, abnormalLabs: [] };
      if (deterministicEmergencyResponse(input)) return; // an accidental flag: covered above
      const output = applyDeterministicSafetyRules(input, result);
      assert.equal(output.urgency, result.urgency);
      assert.equal(output.disclaimer, aiDisclaimer("triage"));
    }),
    { numRuns: 100 },
  );
});
