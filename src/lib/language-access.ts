/**
 * F11 language & accessibility containment (Stage 3, reliability
 * plan §6; full authenticated-UI i18n stays deferred per ADR-0026).
 *
 * Three honest pieces:
 * 1. Meaning-marker verification for translations: numeric tokens
 *    are already masked/verified by translation-mask.ts; here we
 *    additionally require that negation and uncertainty markers in
 *    the English source survive in Hindi/Hinglish output (a dropped
 *    "not" flips clinical meaning while every number stays intact).
 *    Targets without a marker lexicon are reported as skipped, never
 *    silently passed.
 * 2. Reviewed search synonyms (common/regional phrasing -> curated
 *    canonical analytes). Search-only: these never mint analyte
 *    identities or codes.
 * 3. Regional display formatting for numbers/dates. Display-only —
 *    stored quantities are never altered by formatting.
 */
import { normalizeAnalyteName } from "./normalize-analyte-name.ts";

// ---------------------------------------------------------------------------
// 1. Meaning markers
// ---------------------------------------------------------------------------

const EN_NEGATION = /\b(not|no|never|cannot|can't|without|unable)\b|n't\b/i;
const EN_UNCERTAINTY = /\b(may|might|could|possibly|probably|likely|unlikely|uncertain|unknown)\b/i;

const HI_NEGATION = ["नहीं", "बिना", "मत"];
const HI_UNCERTAINTY = ["हो सकता", "शायद", "संभव", "अनिश्चित"];
const HINGLISH_NEGATION = /\b(nahi|nahin|mat|bina)\b/i;
const HINGLISH_UNCERTAINTY = /ho sakta|shayad|mumkin|lagta hai/i;

export type MeaningMarkerReport = {
  ok: boolean;
  /** True when no lexicon exists for the target (check not run, not passed). */
  skipped: boolean;
  issues: string[];
};

function containsAny(text: string, needles: string[]): boolean {
  return needles.some((needle) => text.includes(needle));
}

/**
 * Verify negation/uncertainty survival from English source into a
 * Hindi or Hinglish translation. Deliberately one-directional and
 * conservative: if the source carries the marker class, the
 * translation must carry at least one marker of that class in the
 * target lexicon (Hinglish may also keep the English marker, since
 * code-mixing is natural there). False blocks fall back to the
 * original text, which is the safe direction.
 */
export function verifyMeaningMarkers(
  source: string,
  translated: string,
  targetLang: string,
): MeaningMarkerReport {
  const issues: string[] = [];
  const sourceNegation = EN_NEGATION.test(source);
  const sourceUncertainty = EN_UNCERTAINTY.test(source);

  if (targetLang === "hi") {
    if (sourceNegation && !containsAny(translated, HI_NEGATION)) {
      issues.push("negation in the original has no counterpart in the translation");
    }
    if (sourceUncertainty && !containsAny(translated, HI_UNCERTAINTY)) {
      issues.push("uncertainty in the original has no counterpart in the translation");
    }
    return { ok: issues.length === 0, skipped: false, issues };
  }

  if (targetLang === "hinglish") {
    if (sourceNegation && !HINGLISH_NEGATION.test(translated) && !EN_NEGATION.test(translated)) {
      issues.push("negation in the original has no counterpart in the translation");
    }
    if (
      sourceUncertainty &&
      !HINGLISH_UNCERTAINTY.test(translated) &&
      !EN_UNCERTAINTY.test(translated)
    ) {
      issues.push("uncertainty in the original has no counterpart in the translation");
    }
    return { ok: issues.length === 0, skipped: false, issues };
  }

  return { ok: true, skipped: true, issues: [] };
}

// ---------------------------------------------------------------------------
// 2. Search synonyms (reviewed, search-only)
// ---------------------------------------------------------------------------

/**
 * Common phrasing people actually search by, mapped to curated
 * canonical analyte names (each verified against analytes.v1).
 * Adding entries here needs the same care as the analyte table:
 * a synonym widens retrieval, it never assigns identity.
 */
export const SEARCH_SYNONYMS: Record<string, string[]> = {
  thyroid: ["TSH", "FT4", "FT3", "T4", "T3"],
  "thyroid test": ["TSH", "FT4", "FT3", "T4", "T3"],
  "thyroid report": ["TSH", "FT4", "FT3", "T4", "T3"],
  sugar: ["Glucose", "HbA1c"],
  "blood sugar": ["Glucose", "HbA1c"],
  "sugar test": ["Glucose", "HbA1c"],
  "liver test": ["ALT", "AST", "Total Bilirubin"],
  lft: ["ALT", "AST", "Total Bilirubin"],
  "kidney test": ["Creatinine", "Urea", "Blood Urea Nitrogen"],
  kft: ["Creatinine", "Urea", "Blood Urea Nitrogen"],
};

export function searchSynonymsFor(term: string): string[] {
  return SEARCH_SYNONYMS[normalizeAnalyteName(term)] ?? [];
}

// ---------------------------------------------------------------------------
// 3. Regional display formatting (display-only; stored values untouched)
// ---------------------------------------------------------------------------

export function formatDisplayNumber(value: number, locale = "en-IN"): string {
  return new Intl.NumberFormat(locale, { maximumFractionDigits: 4 }).format(value);
}

/** Format a YYYY-MM-DD storage day for display in a regional locale. */
export function formatDisplayDay(day: string, locale = "en-IN"): string {
  const parsed = new Date(`${day}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime())) return day;
  return new Intl.DateTimeFormat(locale, {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  }).format(parsed);
}
