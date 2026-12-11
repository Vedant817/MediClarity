// Deterministic voice safety layer.
//
// The system prompt in prompt.ts already forbids diagnosis and asks for a
// disclaimer, but the model is a "warm" 8B model and those are instructions it
// can improvise around. This file turns the same rules into properties of the
// code, the way record-chat.ts and triage.ts turn theirs. It matters more
// here than on screen because the answer is SPOKEN: a patient cannot re-read
// a spoken reassurance, or push back against a "you're fine" they heard.
//
// RATE-LIMITED / REMOTE: this worker runs on Cloudflare. Everything here is
// synchronous, dependency-free, and has no network calls.
export const EMERGENCY_NUMBER_INDIA = "112";

const EMERGENCY_PATTERNS: RegExp[] = [
  /chest (pain|tightness|pressure|heaviness)/i,
  /(can't|cannot|unable to).*(breathe|catch (my )?breath)/i,
  /(difficulty|trouble|shortness of) (breathing|breath)/i,
  /severe shortness of breath/i,
  /(faint(ed|ing)?|passed out|lost consciousness|unconscious)/i,
  /(slurred|slurring) (my )?speech/i,
  /\bslurr(ed|ing)\b/i,
  /slurr(ed|ing)/i,
  /one[- ]sided (weakness|numbness)/i,
  /stroke|face (droop|drooping|is drooping)/i,
  /(severe heavy|wont stop|won't stop|won\u2019t stop) bleeding/i,
  /vomiting (or )?blood|cough(ing)? (up )?blood/i,
  /thoughts of (self[- ]harm|suicide)|kill (my)?self|want to die/i,
  /seizure|convuls/i,
  /severe (burn|burns|bench pain)/i,
  /(throat (is )?(swelling|closing)|anaphyla)/i,
];

export function isEmergencyUtterance(text: string): boolean {
  if (typeof text !== "string" || text.length === 0) return false;
  return EMERGENCY_PATTERNS.some((pattern) => pattern.test(text));
}

export const VOICE_EMERGENCY_ANSWER =
  "This could be serious. Call " +
  EMERGENCY_NUMBER_INDIA +
  " now, your local emergency number, and seek care immediately. " +
  "Do not drive yourself. " +
  "This is health information, not medical advice.";

// Phrases that diagnose, or name a condition as fact, that must not be spoken.
// Voice has additional risk: the patient may echo it back to a clinician as "my
// app said I have X".
const DIAGNOSIS_LANGUAGE_PATTERNS: RegExp[] = [
  // "you have [a condition]" / "you're having [a condition]"
  /\byou (have|are having|suffer from|probably have) (a |an )?[a-z]/i,
  // "this is [a condition]" used as a diagnosis, e.g. "this is iron deficiency
  // anemia". Heuristic; over-matches acceptable cases is avoided by anchoring.
  /\bthis (is (or could be )|indicates|suggests|sounds like) (a |that you are )?[a-z]/i,
  /\bconsistent with\b/i,
  /\bcould be (iron defic|anemia|diabet|cancer|leukemia|thyroid|hypothyroid|infect)/i,
  /\b(deficiency|condition|disease|infection|disorder) (named|called)\b/i,
  /\blikely|probably|might (be|have)\b.{0,40}(?:anemia|diabetes|leuk|cancer|hypothyroid|deficienc)/i,
];

export interface VoiceSanitizeResult {
  text: string;
  refusedDiagnosis: boolean;
  addedDisclaimer: boolean;
  emergencyIntercept: boolean;
}

export function sanitizeVoiceAnswer(
  transcript: string,
  raw: string,
  locale?: string,
): VoiceSanitizeResult {
  // Emergency utterance: the patient's own words are the strongest signal, and
  // we answer deterministically rather than trusting the model to repeat them.
  if (isEmergencyUtterance(transcript)) {
    return {
      text: VOICE_EMERGENCY_ANSWER,
      refusedDiagnosis: false,
      addedDisclaimer: false, // already present in the emergency answer
      emergencyIntercept: true,
    };
  }

  // Special tokens (e.g. "<|end|>") are not words; drop them before matching.
  const emptyAnswer =
    "I didn't catch a complete answer. Please ask that again. This is health information, not medical advice.";
  if (!(raw ?? "").replace(/<\|[^|]*\|>/g, " ").trim()) {
    return {
      text: emptyAnswer,
      refusedDiagnosis: false,
      addedDisclaimer: true,
      emergencyIntercept: false,
    };
  }

  let working = (raw ?? "")
    .replace(/<\|[^|]*\|>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  let refusedDiagnosis = false;
  if (DIAGNOSIS_LANGUAGE_PATTERNS.some((pattern) => pattern.test(working))) {
    working =
      "I can't tell you whether this means any specific condition. " +
      "That needs a clinician, who can review your full context. " +
      "What I have is your record, and I can read that to you.";
    refusedDiagnosis = true;
  }

  // Reassurance + emergency: a spoken "you're fine" after a red-flag-sounding
  // answer. Over-triggering here is preferable to letting it through; if the
  // model's own text implies urgency but also reassures, we revert to neutral.
  const reassurance =
    /\b(nothing to worry about|you'?re fine|you are fine|don'?t worry|completely normal for you|no need to worry|your results are normal|results are normal|everything is normal|all normal)\b/gi;
  if (reassurance.test(working) && !refusedDiagnosis) {
    // Keep the rest but strip every reassuring phrase, not just the first.
    reassurance.lastIndex = 0;
    working = working.replace(reassurance, "please discuss this with your clinician").trim();
  }

  const hasDisclaimer =
    /health information, not medical advice|information only, not (medical advice|a diagnosis)/i.test(
      working,
    );
  let addedDisclaimer = false;
  if (!hasDisclaimer && !refusedDiagnosis) {
    working = working + " This is health information, not medical advice.";
    addedDisclaimer = true;
  }

  if (!working) working = "I didn't catch a complete answer. Please ask that again.";
  return { text: working, refusedDiagnosis, addedDisclaimer, emergencyIntercept: false };
}
