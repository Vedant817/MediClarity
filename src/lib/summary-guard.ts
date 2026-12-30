// P4 T4.10 — summary faithfulness guard.
//
// A generated summary is patient-facing prose built from structured labs, and a
// model can write a number that is not in the data, name an analyte the report
// never measured, or slip into a diagnosis or a dose. This module checks the
// text against the rows it was supposed to describe:
//   - every number must correspond to a lab value, a printed range, a unit's
//     own digits, or a count of the rows (list markers and dates are ignored);
//   - every analyte named must be one the report actually carries;
//   - banned diagnostic, reassuring and dosage phrases are refused.
// When the check fails the caller may regenerate once; after that a
// deterministic template written from the rows replaces the text. The template
// cannot hallucinate because it only restates stored fields.
import { analyteTable } from "./analyte-table.ts";
import { mapPrintedName } from "./analyte-mapper.ts";
import { aiDisclaimer } from "./disclaimers.ts";
import { formatPrintedLabValue } from "./lab-display.ts";

export type SummaryLab = {
  test: string;
  canonicalName?: string | null;
  value: number;
  unit?: string | null;
  refMin?: number | null;
  refMax?: number | null;
  flag?: string | null;
  original?: {
    value?: number | null;
    unit?: string | null;
    refMin?: number | null;
    refMax?: number | null;
  } | null;
  canonicalValue?: number | null;
  ucumUnit?: string | null;
  confidence?: string | null;
  correctionCount?: number | null;
};

export type FaithfulnessIssue = {
  kind: "number" | "analyte" | "banned" | "dosage";
  detail: string;
};

export type FaithfulnessResult = { faithful: boolean; issues: FaithfulnessIssue[] };

/** Constants that are legitimate in patient copy without being a lab value. */
const ALLOWED_NUMBERS = new Set([112]); // the emergency number, mandated by N11

const BANNED_PATTERNS: Array<{ label: string; pattern: RegExp }> = [
  { label: "a diagnostic claim", pattern: /\byou (?:have|had|are suffering from)\b/i },
  { label: "a diagnostic claim", pattern: /\bdiagnos(?:is|ed|e)\b/i },
  { label: "a diagnostic claim", pattern: /\bsuffering from\b/i },
  { label: "a diagnostic claim", pattern: /\b(?:confirms|indicates) that you\b/i },
  { label: "reassurance", pattern: /\bnothing to worry\b/i },
  {
    label: "reassurance",
    pattern: /\bno need to (?:see|consult|visit) (?:a|your) (?:doctor|clinician)\b/i,
  },
  { label: "reassurance", pattern: /\bnormal,? so\b/i },
  { label: "reassurance", pattern: /\b(?:don'?t|do not) worry\b/i },
  { label: "reassurance", pattern: /\byou(?:'re| are) fine\b/i },
  { label: "reassurance", pattern: /\bprobably\b/i },
];

// A number followed by a dose unit but not by "/" (so "100 mg/dL" is a
// concentration, not a dose).
const DOSAGE_PATTERN =
  /\b\d+(?:\.\d+)?\s*(?:mg|mcg|µg|ug|ml|g|iu|units?|tabs?|tablets?|capsules?|drops?)\b(?!\s*\/)/gi;

function numeric(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/** Numbers a faithful summary may contain, from the rows themselves. */
function allowedNumbers(labs: SummaryLab[]): number[] {
  const allowed: number[] = [];
  for (const lab of labs) {
    for (const value of [
      lab.value,
      lab.refMin,
      lab.refMax,
      lab.canonicalValue,
      lab.original?.value,
      lab.original?.refMin,
      lab.original?.refMax,
    ]) {
      if (numeric(value)) allowed.push(value);
    }
    // Digits that belong to a unit ("10^3/uL", "x10^9/L") are not a value.
    for (const match of (lab.unit ?? "").matchAll(/\d+(?:\.\d+)?/g)) {
      allowed.push(Number(match[0]));
    }
  }
  // Counts a summary may legitimately state about the rows.
  allowed.push(labs.length);
  for (const flag of ["high", "low", "normal", "unknown"]) {
    allowed.push(labs.filter((lab) => (lab.flag ?? "unknown") === flag).length);
  }
  return allowed;
}

function numbersIn(summary: string): Array<{ value: number; raw: string }> {
  const cleaned = summary
    // list and heading markers ("1.", "## 2)")
    .replace(/^#{0,6}\s*\d+[.)]\s+/gm, "")
    // dates are provenance, not clinical claims
    .replace(/\b\d{4}-\d{2}-\d{2}\b/g, " ")
    .replace(/\b\d{1,2}\/\d{1,2}\/\d{2,4}\b/g, " ")
    // numbers that are part of a unit exponent ("10^3/uL", "10*9/L", "x10^6")
    .replace(/\bx?10[\^*]\d+\s*\/\s*[A-Za-z{}µμ]+/g, " ");
  const numbers: Array<{ value: number; raw: string }> = [];
  for (const match of cleaned.matchAll(/\d+(?:\.\d+)?/g)) {
    // Digits glued to letters are part of a name token (T4, B12, HbA1c),
    // not a clinical quantity - dosage-shaped values are still caught by
    // DOSAGE_PATTERN below.
    const idx = match.index ?? 0;
    const before = cleaned[idx - 1] ?? "";
    const after = cleaned[idx + match[0].length] ?? "";
    if (/[a-z]/i.test(before) || /[a-z]/i.test(after)) continue;
    numbers.push({ value: Number(match[0]), raw: match[0] });
  }
  return numbers;
}

function numberIsAllowed(value: number, allowed: number[]): boolean {
  if (ALLOWED_NUMBERS.has(value)) return true;
  return allowed.some((candidate) => {
    const tolerance = Math.max(0.05, Math.abs(candidate) * 0.01);
    return Math.abs(value - candidate) <= tolerance;
  });
}

/** Terms that name a curated analyte, longest first so "free t4" beats "t4". */
const ANALYTE_TERMS: Array<{ term: string; canonicalName: string }> = (() => {
  const seen = new Map<string, string>();
  for (const analyte of analyteTable.analytes) {
    for (const term of [analyte.canonicalName, analyte.displayName, ...analyte.aliases]) {
      const key = term.trim().toLowerCase();
      if (key.length < 3 || seen.has(key)) continue;
      seen.set(key, analyte.canonicalName);
    }
  }
  return [...seen]
    .map(([term, canonicalName]) => ({ term, canonicalName }))
    .sort((a, b) => b.term.length - a.term.length);
})();

function canonicalOf(lab: SummaryLab): string {
  const mapped = mapPrintedName(lab.canonicalName || lab.test);
  return mapped.analyte?.canonicalName ?? (lab.canonicalName || lab.test).trim();
}

function analytesIn(summary: string): string[] {
  let lower = ` ${summary.toLowerCase().replace(/[^a-z0-9]+/g, " ")} `;
  const found = new Set<string>();
  // Longest-match masking: "hemoglobin a1c" claims its span before the
  // shorter "hemoglobin" term can double-match a different analyte
  // (QA2 delta finding: false analyte flags on canonical names).
  for (const { term, canonicalName } of ANALYTE_TERMS) {
    const normalized = term.replace(/[^a-z0-9]+/g, " ").trim();
    if (!normalized) continue;
    const needle = ` ${normalized} `;
    if (lower.includes(needle)) {
      found.add(canonicalName);
      lower = lower.replaceAll(needle, " ");
    }
  }
  return [...found];
}

/** Check one generated summary against the rows it describes. */
export function checkSummaryFaithfulness(summary: string, labs: SummaryLab[]): FaithfulnessResult {
  const issues: FaithfulnessIssue[] = [];
  const text = summary ?? "";

  const allowed = allowedNumbers(labs);
  for (const { value, raw } of numbersIn(text)) {
    if (!numberIsAllowed(value, allowed)) {
      issues.push({ kind: "number", detail: `${raw} is not in the structured results` });
    }
  }

  const present = new Set(labs.map(canonicalOf));
  for (const analyte of analytesIn(text)) {
    if (!present.has(analyte)) {
      issues.push({ kind: "analyte", detail: `${analyte} is not in this report` });
    }
  }

  for (const { label, pattern } of BANNED_PATTERNS) {
    const match = pattern.exec(text);
    if (match) issues.push({ kind: "banned", detail: `${label}: "${match[0]}"` });
  }
  for (const match of text.matchAll(DOSAGE_PATTERN)) {
    issues.push({ kind: "dosage", detail: `a dose is out of scope: "${match[0]}"` });
  }

  return { faithful: issues.length === 0, issues };
}

/**
 * Deterministic fallback: restates stored fields only, so it cannot invent a
 * value, an analyte or a diagnosis.
 */
export function templateSummary(labs: SummaryLab[]): string {
  const lines = ["## Your results", ""];
  if (labs.length === 0) {
    lines.push("No structured lab results were available for this report.");
  } else {
    lines.push(
      `${labs.length} result${labs.length === 1 ? "" : "s"} ${labs.length === 1 ? "was" : "were"} read from this report:`,
      "",
    );
    for (const lab of labs.slice(0, 60)) {
      const name = lab.canonicalName || lab.test;
      // Printed precision preserved (Codex P2 on PR #46): the fallback
      // restates the document's own numbers via the shared display policy
      // instead of rounding every stored value.
      const printed = formatPrintedLabValue(lab);
      const unit = printed.unit ? ` ${printed.unit}` : "";
      const flag = lab.flag && lab.flag !== "unknown" ? ` (${lab.flag})` : "";
      lines.push(`- ${name}: ${printed.value}${unit}${flag}`);
    }
    if (labs.length > 60) lines.push(`- ... and ${labs.length - 60} more`);
  }
  lines.push(
    "",
    "## What to do",
    "",
    "Discuss these results and the reference ranges printed by your laboratory with a qualified clinician.",
    "",
    aiDisclaimer("summary"),
  );
  return lines.join("\n");
}

/**
 * Count-only floor used when even the template fails the faithfulness
 * check (a printed name can itself contain a banned phrase, e.g.
 * "you have diabetes" or a dose-like unit). Only curated canonical
 * names from the analyte table are emitted - never the printed
 * free-text name, never a raw unit string.
 */
export function safeCountSummary(labs: SummaryLab[]): string {
  const lines = ["## Your results", ""];
  lines.push(
    `${labs.length} result${labs.length === 1 ? "" : "s"} ${labs.length === 1 ? "was" : "were"} read from this report.`,
  );
  const mapped: string[] = [];
  for (const lab of labs) {
    const mapping = mapPrintedName(lab.test);
    if (mapping.analyte)
      mapped.push(`- ${mapping.analyte.canonicalName}: ${formatPrintedLabValue(lab).value}`);
  }
  if (mapped.length > 0) {
    lines.push("", ...mapped);
  }
  lines.push(
    "",
    "Discuss these results and the reference ranges printed by your laboratory with a qualified clinician.",
    "",
    aiDisclaimer("summary"),
  );
  return lines.join("\n");
}

/**
 * The one safe fallback construction, shared by guardSummary and the
 * degraded-summary path: template if it carries no banned/dosage
 * hazard, else the curated count-only summary. (Analyte/number lexical
 * artifacts alone do not force the poorer summary - the template's
 * numbers and names derive directly from the structured rows.)
 */
export function buildSafeFallbackSummary(labs: SummaryLab[]): string {
  const templated = templateSummary(labs);
  const hazards = checkSummaryFaithfulness(templated, labs).issues.filter(
    (issue) => issue.kind === "banned" || issue.kind === "dosage",
  );
  return hazards.length === 0 ? templated : safeCountSummary(labs);
}

export type GuardResult = {
  summary: string;
  attempts: number;
  fellBack: boolean;
  issues: FaithfulnessIssue[];
};

/**
 * Check, regenerate once if a callback is supplied, then fall back to the
 * template. The template is the floor: a patient always gets something true.
 */
export async function guardSummary(input: {
  summary: string;
  labs: SummaryLab[];
  regenerate?: (previous: string, issues: FaithfulnessIssue[]) => Promise<string>;
  maxAttempts?: number;
}): Promise<GuardResult> {
  const maxAttempts = Math.max(1, input.maxAttempts ?? 2);
  let summary = input.summary;
  let attempts = 1;
  let check = checkSummaryFaithfulness(summary, input.labs);

  while (!check.faithful && attempts < maxAttempts && input.regenerate) {
    summary = await input.regenerate(summary, check.issues);
    attempts += 1;
    check = checkSummaryFaithfulness(summary, input.labs);
  }

  if (!check.faithful) {
    return {
      summary: buildSafeFallbackSummary(input.labs),
      attempts,
      fellBack: true,
      issues: check.issues,
    };
  }
  return { summary, attempts, fellBack: false, issues: [] };
}
