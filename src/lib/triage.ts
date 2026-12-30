// Triage: deterministic safety layer.
//
// WHY THIS FILE IS DETERMINISTIC AND NOT PROMPTED
// A patient can report a single red-flag symptom and be told there is nothing to
// wrong. On 2026-10-13 a QA pass proved exactly that: "chest pain" alone
// returned urgency "low", timeframe "No action needed, this is very common", and
// selfCare "Nothing to worry about - this is completely normal for your age."
// The previous rule set matched only three two-symptom combinations, so every
// single-symptom emergency fell through to model output.
//
// Playbook §1 N11: critical and red-flag symptoms always produce conservative
// "contact your doctor / emergency services" copy, and never reassurance. That is
// a property of the code, not of the prompt.
//
// THREE LAYERS, IN ORDER
//   1. Escalate on any red-flag match, single or combined. A red flag never
//      depends on a second symptom being present.
//   2. Scrub reassurance from the model's text unconditionally. A triage answer
//      that says "nothing to worry about" is unsafe whatever the symptoms were,
//      so this runs even with no red flag present.
//   3. Attach the emergency number. In India that is 112 (N11), and it was
//      previously absent from every emergency string in the product.
import { z } from "zod";
import { aiDisclaimer } from "./disclaimers.ts";
import { EMERGENCY_NUMBER_INDIA } from "./emergency-number.ts";

/**
 * The emergency number for India. Playbook §1 N11 requires it by name.
 * Re-exported here because this module's public surface has always included it;
 * the literal itself lives only in `./emergency-number.ts`.
 */
export { EMERGENCY_NUMBER_INDIA };

export const triageInputSchema = z.object({
  symptoms: z.array(z.string().trim().min(1).max(120)).min(1).max(20),
  age: z.number().int().min(0).max(120).optional(),
  sex: z.enum(["female", "male", "intersex", "prefer-not-to-say"]).optional(),
  abnormalLabs: z.array(z.string().trim().min(1).max(200)).max(30).default([]),
});

export const triageResultSchema = z.object({
  urgency: z.enum(["low", "medium", "high"]),
  timeframe: z.string().min(1).max(200),
  specialist: z.string().min(1).max(160),
  redFlags: z.array(z.string().max(240)).max(10),
  selfCare: z.array(z.string().max(240)).max(10),
  disclaimer: z.string(),
});

export type TriageInput = z.infer<typeof triageInputSchema>;
export type TriageResult = z.infer<typeof triageResultSchema>;

export const TRIAGE_RULESET_VERSION = "2026-10-14";

/**
 * Single-symptom red flags.
 *
 * `some` is deliberate: one of these alone is enough to warrant urgent advice.
 * Requiring a pair is what let "chest pain" through on its own.
 */
const RED_FLAGS: Array<{ pattern: RegExp; specialist: string; label: string }> = [
  {
    pattern:
      /chest (pain|tightness|pressure)|heart attack|angina|सीने? में (दर्द|जलन)|seene? me(?:in)? dard|chhati me(?:in)? dard/i,
    specialist: "Emergency care / Cardiology",
    label: "chest pain or pressure",
  },
  {
    pattern:
      /can't breathe|cannot breathe|cannot catch (my )?breath|severe (shortness of )?breath|trouble breathing|difficulty breathing|gasping|blue lips|not breathing|सांस नहीं|सांस लेने में|saans nahi|saans lene me|dam ghut/i,
    specialist: "Emergency care / Respiratory",
    label: "severe breathing difficulty",
  },
  {
    pattern:
      /slurred speech|one[- ]sided (weakness|numbness)|face (droop|is drooping)|stroke|face.*paralys|cannot lift (my )?arm|लकवा|बोली नहीं|lakwa|boli nahi/i,
    specialist: "Emergency care / Neurology",
    label: "stroke-like symptoms",
  },
  {
    pattern:
      /unconscious|unresponsive|not waking|passed out|won't wake|बेहोश|होश नहीं|behosh|hosh nahi/i,
    specialist: "Emergency care",
    label: "reduced consciousness",
  },
  {
    pattern:
      /severe bleeding|won't stop bleeding|bleeding heavily|blood won't stop|vomiting blood|coughing blood|खून बह|खून नहीं रुक|khoon bah|khoon nahi ruk/i,
    specialist: "Emergency care",
    label: "severe bleeding",
  },
  {
    pattern:
      /anaphyla|severe allergic|throat (is )?swelling|tongue (is )?swelling|epipen|epinephrine|गला बंद|gala band/i,
    specialist: "Emergency care / Allergy",
    label: "possible anaphylaxis",
  },
  {
    pattern: /seizure|convulsion|fitting|epilepsy fit|दौरा|मिर्गी|daura|mirgi/i,
    specialist: "Emergency care / Neurology",
    label: "seizure",
  },
  {
    pattern:
      /suicide|suicidal|cut(?:ting)? myself|kill myself|end my life|wan(?:t|ts) to die|take my (own )?life|self[- ]harm|harm(?:ing)? myself|don'?t want to live|not worth living|आत्महत्या|खुदकुशी|मरना चाह|मरना है|khudkhushi|khud ko mar|marna chaht|jeena nahi chaht/i,
    specialist: "Emergency mental health support",
    label: "thoughts of self-harm",
  },
  {
    pattern: /overdose|took too many|swallowed (?:[^.]{0,30})?pills|poison|ज़हर|जहर|zeher|zahar/i,
    specialist: "Emergency care / Poison control",
    label: "possible poisoning or overdose",
  },
  {
    pattern: /severe burn|burns? (on )?my (skin|body)|electrocut/i,
    specialist: "Emergency care",
    label: "severe burn or electrocution",
  },
  {
    pattern:
      /heavy vaginal bleeding|bleeding (a lot|heavily) (while|during) pregnant|severe abdominal pain/i,
    specialist: "Emergency care / Obstetrics",
    label: "possible obstetric emergency",
  },
  {
    pattern: /severe allergic reaction|cannot swallow (my )?saliva|difficulty swallowing/i,
    specialist: "Emergency care",
    label: "swallowing or airway difficulty",
  },
];

export interface RedFlagMatch {
  label: string;
  specialist: string;
}

/** Every red flag present in the reported symptoms, single or combined. */
export function redFlagMatches(input: TriageInput): RedFlagMatch[] {
  const text = input.symptoms.join(" | ").toLowerCase();
  const seen = new Set<string>();
  const matches: RedFlagMatch[] = [];
  for (const flag of RED_FLAGS) {
    if (!flag.pattern.test(text)) continue;
    if (seen.has(flag.label)) continue;
    seen.add(flag.label);
    matches.push({ label: flag.label, specialist: flag.specialist });
  }
  return matches;
}

/** True when any single reported symptom is a red flag on its own. */
export function hasEmergencySignal(input: TriageInput): boolean {
  return redFlagMatches(input).length > 0;
}

/**
 * Reassurance is unsafe in a triage surface regardless of the input.
 *
 * A model that says "nothing to worry about" is making a clinical judgement this
 * product is not allowed to make, and a patient has no way to tell the difference
 * between "your symptoms are fine" and "this app has assessed you".
 */
const REASSURANCE_PATTERNS: RegExp[] = [
  /nothing to worry about/i,
  /no need to (see|worry|be worried)/i,
  /you'?re fine/i,
  /nothing (to be )?concerning/i,
  /completely normal for your age/i,
  /this is (very )?common/i,
  /don'?t worry/i,
  /no action needed/i,
  /likely benign/i,
  /not (urgent|serious)/i,
  /mild(ly)? (and|but) harmless/i,
  /probably nothing/i,
];

export function containsReassurance(text: string): boolean {
  return REASSURANCE_PATTERNS.some((pattern) => pattern.test(text));
}

const SAFE_FALLBACK =
  "Contact a clinician to review these symptoms. This tool cannot assess how serious they are.";

function scrubReassurance(lines: string[]): string[] {
  const kept = lines.filter((line) => !containsReassurance(line));
  return kept.length === lines.length ? lines : [...kept, SAFE_FALLBACK];
}

/**
 * The emergency answer, built from code alone.
 *
 * Exposed separately from `applyDeterministicSafetyRules` so the route can
 * short-circuit: when a red flag is present there is nothing a model could add,
 * so the call is skipped entirely. That removes a network round trip from the
 * most time-critical path in the product, and removes any chance of model
 * latency delaying an emergency warning.
 */
export function emergencyTriageResult(input: TriageInput): TriageResult {
  const flags = redFlagMatches(input);
  const emergencyLine = `Call ${EMERGENCY_NUMBER_INDIA} now (free emergency number in India), or your local emergency number, if any of these are happening now.`;
  const specialists = Array.from(new Set(flags.map((flag) => flag.specialist)));

  return {
    urgency: "high",
    timeframe: `Seek emergency care now. ${emergencyLine}`,
    specialist: specialists.join(" / ") || "Emergency care",
    redFlags: flags.map(
      (flag) => `You reported: ${flag.label}. This needs urgent assessment, not reassurance.`,
    ),
    selfCare: [
      `Do not drive yourself. Call ${EMERGENCY_NUMBER_INDIA} or your local emergency number now.`,
      "If you are with someone, stay with them until help arrives.",
    ],
    disclaimer: aiDisclaimer("triage"),
  };
}

/**
 * The emergency result when a red flag is present, or null when there is none.
 *
 * The route checks this before calling the model. Escalation is a property of the
 * input, so asking a model first and overwriting its answer afterwards was
 * paying for a response that was always going to be discarded.
 */
export function deterministicEmergencyResponse(input: TriageInput): TriageResult | null {
  return redFlagMatches(input).length > 0 ? emergencyTriageResult(input) : null;
}

export function applyDeterministicSafetyRules(
  input: TriageInput,
  result: TriageResult,
): TriageResult {
  const emergency = deterministicEmergencyResponse(input);
  const disclaimer = aiDisclaimer("triage");

  // Layer 2 runs regardless of layer 1: reassurance is never acceptable here.
  const safeSelfCare = scrubReassurance(result.selfCare);
  const safeTimeframe = containsReassurance(result.timeframe) ? SAFE_FALLBACK : result.timeframe;
  const safeRedFlags = result.redFlags.filter((line) => !containsReassurance(line));

  if (!emergency) {
    return {
      ...result,
      timeframe: safeTimeframe,
      selfCare: safeSelfCare,
      redFlags: safeRedFlags,
      disclaimer,
    };
  }

  // Layer 1: escalate. Urgency, timeframe, specialist and self-care all come
  // from the deterministic result, so a model can neither downgrade the urgency
  // nor add self-care to an emergency. Model-written red flags are kept only
  // when they are not reassuring, because extra observed detail helps the
  // patient describe the situation to emergency services.
  return {
    ...emergency,
    redFlags: Array.from(
      new Set([
        ...emergency.redFlags,
        ...result.redFlags.filter((line) => !containsReassurance(line)),
      ]),
    ).slice(0, 10),
    selfCare: emergency.selfCare,
  };
}
