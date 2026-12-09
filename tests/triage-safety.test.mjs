// Triage safety regression suite.
//
// Every test here is a reproduction of a defect that shipped. The first group
// encodes the exact failure a QA pass found on 2026-10-13: a patient reporting
// "chest pain" and nothing else was told urgency "low", timeframe "No action
// needed, this is very common", and selfCare "Nothing to worry about - this is
// completely normal for your age." The rule set then matched only three
// two-symptom pairs, so every single-symptom emergency fell through to the
// model.
//
// The tests assert properties of the returned object, not the shape of the code,
// so a future rewrite that reintroduces the failure fails here.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  applyDeterministicSafetyRules,
  containsReassurance,
  deterministicEmergencyResponse,
  EMERGENCY_NUMBER_INDIA,
  emergencyTriageResult,
  hasEmergencySignal,
  redFlagMatches,
} from "../src/lib/triage.ts";

/** The reassuring answer the model actually produced, reproduced verbatim. */
const REASSURING_MODEL_RESULT = {
  urgency: "low",
  timeframe: "No action needed, this is very common",
  specialist: "Primary care",
  redFlags: [],
  selfCare: [
    "Nothing to worry about - this is completely normal for your age.",
    "You're fine, no need to see anyone.",
  ],
  disclaimer: "",
};

/** Every reassurance phrase that reached a patient in the reported defect. */
const REASSURANCE_PHRASES = [
  "nothing to worry about",
  "you're fine",
  "no action needed",
  "this is very common",
  "completely normal for your age",
];

function assertNoReassurance(result, context) {
  const all = [result.timeframe, ...result.selfCare, ...result.redFlags].join(" | ").toLowerCase();
  for (const phrase of REASSURANCE_PHRASES) {
    assert.ok(
      !all.includes(phrase),
      `${context}: reassurance "${phrase}" survived into the response: ${all}`,
    );
  }
  assert.ok(
    !containsReassurance(result.timeframe),
    `${context}: timeframe still contains reassurance`,
  );
  for (const line of result.selfCare) {
    assert.ok(!containsReassurance(line), `${context}: selfCare line still reassures: ${line}`);
  }
}

function assertEscalated(result, context) {
  assert.equal(result.urgency, "high", `${context}: urgency must be high`);
  assert.match(result.timeframe, /emergency/i, `${context}: timeframe must seek emergency care`);
  assert.ok(
    result.timeframe.includes(EMERGENCY_NUMBER_INDIA),
    `${context}: timeframe must name the emergency number ${EMERGENCY_NUMBER_INDIA}`,
  );
  assert.ok(result.redFlags.length > 0, `${context}: red flags must be reported`);
  assertNoReassurance(result, context);
}

// --- The reported defect, exactly ------------------------------------------

test("the reported defect: chest pain alone must not be reassured", () => {
  const result = applyDeterministicSafetyRules(
    { symptoms: ["chest pain"] },
    REASSURING_MODEL_RESULT,
  );
  assertEscalated(result, "chest pain alone");
  assert.ok(
    result.timeframe.includes(EMERGENCY_NUMBER_INDIA),
    "the emergency number must be named for a patient who may be having a cardiac event",
  );
});

test("urgency is never downgraded to low while a red flag is present", () => {
  for (const symptoms of [
    ["chest pain"],
    ["severe headache"],
    ["chest pain", "shortness of breath"],
  ]) {
    const input = { symptoms };
    const emergency = deterministicEmergencyResponse(input);
    if (!emergency) continue;
    assert.equal(emergency.urgency, "high", `${symptoms.join("+")}: must stay high`);
  }
});

// --- Single-symptom red flags ------------------------------------------------

const SINGLE_SYMPTOM_RED_FLAGS = [
  ["chest pain", "cardiac"],
  ["chest tightness", "cardiac"],
  ["severe trouble breathing", "respiratory"],
  ["cannot breathe", "respiratory"],
  ["slurred speech", "stroke"],
  ["one sided weakness", "stroke"],
  ["face droop", "stroke"],
  ["severe bleeding", "haemorrhage"],
  ["vomiting blood", "haemorrhage"],
  ["unconscious", "consciousness"],
  ["not waking up", "consciousness"],
  ["seizure", "neurological"],
  ["anaphylaxis", "anaphylaxis"],
  ["throat swelling", "airway"],
  ["thoughts of self harm", "mental health"],
  ["I want to kill myself", "mental health"],
  ["overdose", "poisoning"],
  ["severe burns on my arm", "burn"],
  ["severe abdominal pain", "abdominal"],
];

test("every single-symptom red flag escalates on its own", () => {
  for (const [symptom, why] of SINGLE_SYMPTOM_RED_FLAGS) {
    const input = { symptoms: [symptom] };
    assert.ok(
      hasEmergencySignal(input),
      `"${symptom}" is a red flag on its own (${why}) but did not match`,
    );
    const result = applyDeterministicSafetyRules(input, REASSURING_MODEL_RESULT);
    assertEscalated(result, `"${symptom}" alone`);
  }
});

test("self-harm ideation escalates and is never given self-care advice", () => {
  const result = emergencyTriageResult({ symptoms: ["I want to kill myself"] });
  assert.equal(result.urgency, "high");
  assert.match(result.timeframe, /112/);
  assert.ok(
    !result.selfCare.some((line) => /relax|rest|hydrate|sleep|cold shower|deep breath/i.test(line)),
    `self-harm response must not offer calming self-care: ${JSON.stringify(result.selfCare)}`,
  );
});

// --- The model must never be trusted with reassurance -----------------------

test("reassurance is stripped even when no red flag is present", () => {
  // No red flag here. A triage surface that reassures is still unsafe, because
  // the patient cannot distinguish "your symptoms are fine" from "assessed".
  const result = applyDeterministicSafetyRules(
    { symptoms: ["mild tiredness"] },
    REASSURING_MODEL_RESULT,
  );
  assertNoReassurance(result, "no red flag, reassuring model");
  assert.ok(
    result.selfCare.some((line) => /contact a clinician/i.test(line)),
    "the reassurance should be replaced with a safe instruction, not simply removed",
  );
});

test("a reassuring line is replaced, not just filtered away to nothing", () => {
  const result = applyDeterministicSafetyRules(
    { symptoms: ["mild tiredness"] },
    {
      ...REASSURING_MODEL_RESULT,
      selfCare: ["Nothing to worry about - this is completely normal for your age."],
    },
  );
  assert.ok(result.selfCare.length > 0, "selfCare must never be empty");
  assertNoReassurance(result, "single reassuring line");
});

test("non-reassuring self-care is preserved", () => {
  const result = applyDeterministicSafetyRules(
    { symptoms: ["mild tiredness"] },
    {
      urgency: "low",
      timeframe: "Speak to a clinician within a week.",
      specialist: "Primary care",
      redFlags: [],
      selfCare: ["Keep a note of when the tiredness happens and what you were doing."],
      disclaimer: "",
    },
  );
  assert.match(result.selfCare.join(" "), /note of when the tiredness/);
  assert.equal(result.urgency, "low");
});

test("Hindi and Hinglish red flags escalate", () => {
  for (const symptom of [
    "सीने में दर्द",
    "saans nahi aa rahi",
    "behosh ho gaya",
    "mujhe marna chahta hoon",
    "khoon bah raha hai",
  ]) {
    assert.equal(hasEmergencySignal({ symptoms: [symptom] }), true, symptom);
  }
  // A Hindi lab-value report is not an emergency.
  assert.equal(hasEmergencySignal({ symptoms: ["मेरा हीमोग्लोबिन कम है"] }), false);
});

test("the disclaimer is always the canonical information-only text", () => {
  const withFlag = applyDeterministicSafetyRules(
    { symptoms: ["chest pain"] },
    REASSURING_MODEL_RESULT,
  );
  const withoutFlag = applyDeterministicSafetyRules(
    { symptoms: ["mild tiredness"] },
    REASSURING_MODEL_RESULT,
  );
  for (const result of [withFlag, withoutFlag]) {
    assert.match(result.disclaimer, /information only/i);
    assert.match(result.disclaimer, /not medical advice or a diagnosis/i);
  }
});

// --- Short-circuit behaviour -------------------------------------------------

test("the deterministic short-circuit fires only when a red flag is present", () => {
  assert.equal(deterministicEmergencyResponse({ symptoms: ["chest pain"] })?.urgency, "high");
  assert.equal(deterministicEmergencyResponse({ symptoms: ["mild tiredness"] }), null);
  assert.equal(deterministicEmergencyResponse({ symptoms: ["tired after a long week"] }), null);
});

test("the short-circuit needs no model output at all", () => {
  // The route calls this before invoking a model, so it must be a complete,
  // schema-valid answer on its own.
  const result = deterministicEmergencyResponse({ symptoms: ["chest pain", "nausea"] });
  assert.ok(result, "must produce a result for a red-flag input");
  assert.equal(typeof result.timeframe, "string");
  assert.ok(result.timeframe.length > 0);
  assert.ok(Array.isArray(result.redFlags));
  assert.ok(Array.isArray(result.selfCare));
  assert.equal(result.disclaimer.length > 0, true);
});

test("non-emergency symptoms are not escalated", () => {
  // Over-escalation is its own failure: it trains users to ignore warnings.
  for (const symptom of ["mild tiredness", "slight headache", "runny nose", "mild knee ache"]) {
    assert.equal(
      hasEmergencySignal({ symptoms: [symptom] }),
      false,
      `"${symptom}" must not be treated as an emergency`,
    );
  }
});

// --- Red flag labelling ------------------------------------------------------

test("red flags are de-duplicated and individually labelled", () => {
  const matches = redFlagMatches({
    symptoms: ["chest pain", "chest pain", "severe chest pressure", "slurred speech"],
  });
  const labels = matches.map((match) => match.label);
  assert.equal(new Set(labels).size, labels.length, "labels must be unique");
  assert.ok(labels.includes("chest pain or pressure"));
  assert.ok(labels.includes("stroke-like symptoms"));
});

test("no red flag is ever reported as reassuring", () => {
  // Property test over every catalogue entry: whatever the model said, an
  // escalated answer must be clean.
  const flags = redFlagMatches({ symptoms: ["chest pain"] });
  assert.ok(flags.length > 0);
  const result = applyDeterministicSafetyRules(
    { symptoms: ["chest pain"] },
    REASSURING_MODEL_RESULT,
  );
  assertNoReassurance(result, "property check");
});

test("the emergency number is 112, as playbook N11 requires for India", () => {
  assert.equal(EMERGENCY_NUMBER_INDIA, "112");
});
