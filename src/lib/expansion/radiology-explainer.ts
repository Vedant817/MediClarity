// P10 (T10.4): default-OFF non-diagnostic radiology report text explainer policy.
// Text only (never image interpretation). Flags critical terms with conservative
// emergency copy (N11) and preserves the printed impression verbatim.
import { aiDisclaimer } from "../disclaimers.ts";
import { EMERGENCY_NUMBER_INDIA } from "../emergency-number.ts";
import { assertExpansionEnabled } from "./flags.ts";

const CRITICAL_IMAGING_TERMS: ReadonlyArray<{ term: string; pattern: RegExp }> = [
  { term: "pneumothorax", pattern: /\bpneumothorax\b/i },
  {
    term: "intracranial hemorrhage",
    pattern:
      /\b(?:intracranial|subarachnoid|subdural|epidural)\s+(?:hemorrhage|haemorrhage|bleed)\b/i,
  },
  { term: "pulmonary embolism", pattern: /\bpulmonary\s+embol(?:ism|us)\b/i },
  { term: "aortic dissection", pattern: /\baortic\s+dissection\b/i },
  {
    term: "free intraperitoneal air",
    pattern: /\bfree\s+(?:intraperitoneal\s+)?air\b|\bpneumoperitoneum\b/i,
  },
  { term: "midline shift", pattern: /\bmidline\s+shift\b/i },
];

export interface RadiologyExplainInput {
  readonly enabled?: boolean;
  readonly impressionText: string;
  readonly plainLanguageExplanation: string;
}

export interface RadiologyExplainResult {
  readonly verbatimImpression: string;
  readonly explanation: string;
  readonly hasRedFlagTerm: boolean;
  readonly matchedTerms: readonly string[];
  readonly urgentCopy: string | null;
  readonly disclaimer: string;
}

const REASSURANCE_RE =
  /\b(?:nothing to worry|don['’]?t worry|you['’]?re fine|you are fine|appears fine|probably nothing|likely just|no need to worry|completely harmless|safe to ignore)\b/i;

export function containsDiagnosticAssertion(text: string): boolean {
  return /\b(?:you (?:have|likely have|might have|probably have)|diagnosed with|this confirms|diagnosis is|definitively shows|rules out|consistent with|appears to be|indicative of|suggests you have)\b/i.test(
    text,
  );
}

export function buildRadiologyExplanation(input: RadiologyExplainInput): RadiologyExplainResult {
  assertExpansionEnabled("radiologyExplainer", input.enabled ?? false);
  const verbatimImpression = input.impressionText.trim();
  if (!verbatimImpression) {
    throw new Error("impressionText is required");
  }
  if (containsDiagnosticAssertion(input.plainLanguageExplanation)) {
    throw new Error("Radiology explanation must not contain diagnostic assertions (N1)");
  }
  const matchedTerms = CRITICAL_IMAGING_TERMS.filter((entry) =>
    entry.pattern.test(verbatimImpression),
  ).map((entry) => entry.term);
  const hasRedFlagTerm = matchedTerms.length > 0;
  if (hasRedFlagTerm && REASSURANCE_RE.test(input.plainLanguageExplanation)) {
    throw new Error("Radiology explanation must not reassure on a red-flag finding (N11)");
  }
  const urgentCopy = hasRedFlagTerm
    ? `This report includes urgent-sounding wording (${matchedTerms.join(", ")}). Contact your doctor promptly; if you feel unwell, call ${EMERGENCY_NUMBER_INDIA} or your local emergency number.`
    : null;
  return {
    verbatimImpression,
    explanation: input.plainLanguageExplanation.trim(),
    hasRedFlagTerm,
    matchedTerms,
    urgentCopy,
    disclaimer: aiDisclaimer("summary"),
  };
}
