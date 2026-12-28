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
    pattern: /\bfree\s+(?:intraperitoneal\s+)?air\b|\bpneumoperitoneum\b|\bbowel\s+perforation\b/i,
  },
  { term: "midline shift", pattern: /\bmidline\s+shift\b/i },
  {
    term: "acute stroke / infarct",
    pattern: /\bacute\s+(?:ischemic\s+|ischaemic\s+|hemorrhagic\s+)?(?:stroke|infarct)\b/i,
  },
  { term: "cauda equina compression", pattern: /\bcauda\s+equina\b/i },
  { term: "ectopic pregnancy", pattern: /\bectopic\s+pregnancy\b/i },
  { term: "deep vein thrombosis", pattern: /\bdeep\s+vein\s+thrombosis\b|\bacute\s+dvt\b/i },
  { term: "orbital cellulitis", pattern: /\borbital\s+cellulitis\b/i },
];

export interface RadiologySections {
  readonly technique: string;
  readonly comparison: string;
  readonly findings: string;
  readonly impression: string;
  readonly recommendation: string;
}

const SECTION_HEADERS: ReadonlyArray<{ key: keyof RadiologySections; pattern: RegExp }> = [
  { key: "technique", pattern: /^\s*(?:technique|protocol|study|examination)\s*[:\-]\s*/i },
  { key: "comparison", pattern: /^\s*(?:comparison|prior\s+study)\s*[:\-]\s*/i },
  { key: "findings", pattern: /^\s*(?:findings|observations)\s*[:\-]\s*/i },
  { key: "impression", pattern: /^\s*(?:impression|opinion|conclusion|summary)\s*[:\-]\s*/i },
  { key: "recommendation", pattern: /^\s*(?:recommendation|advice|note)\s*[:\-]\s*/i },
];

/**
 * Deterministically split printed radiology report text into canonical
 * DiagnosticReportImaging sections without inventing or summarizing content.
 */
export function splitRadiologySections(rawText: string): RadiologySections {
  const sections: Record<keyof RadiologySections, string[]> = {
    technique: [],
    comparison: [],
    findings: [],
    impression: [],
    recommendation: [],
  };
  let activeKey: keyof RadiologySections | null = null;
  for (const rawLine of String(rawText ?? "").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    let matchedHeader = false;
    for (const header of SECTION_HEADERS) {
      if (header.pattern.test(line)) {
        activeKey = header.key;
        const remainder = line.replace(header.pattern, "").trim();
        if (remainder) sections[activeKey].push(remainder);
        matchedHeader = true;
        break;
      }
    }
    if (!matchedHeader && activeKey) {
      sections[activeKey].push(line);
    }
  }
  return {
    technique: sections.technique.join("\n"),
    comparison: sections.comparison.join("\n"),
    findings: sections.findings.join("\n"),
    impression: sections.impression.join("\n"),
    recommendation: sections.recommendation.join("\n"),
  };
}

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
