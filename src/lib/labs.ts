// P4 T4.2 — the normalizer, now driven by the mapping engine.
//
// `normalizeLab` is the only path from an extracted row to a stored lab. The
// name goes through `mapPrintedName` (fail-closed, exact) and the units go
// through the curated table's sourced conversions; an unrecognised name keeps
// its printed text as the canonical name, claims no standard code, and says so
// in the provenance.
import { z } from "zod";

import { analyteTable } from "./analyte-table.ts";
import { mapPrintedName } from "./analyte-mapper.ts";
import { codingForMapping, type LoincReviewState } from "./loinc.ts";
import { toUcumUnit } from "./ucum.ts";
import { parsePrintedRange, selectBand } from "./range-parse.ts";

export const NORMALIZATION_VERSION = "2026-10-15";

export const extractedLabSchema = z.object({
  test: z.string().trim().min(1).max(160),
  value: z.number().finite(),
  unit: z.string().trim().max(40).nullish(),
  refMin: z.number().finite().nullish(),
  refMax: z.number().finite().nullish(),
  /** The printed reference-range cell, verbatim, when the report has one. */
  refText: z.string().trim().max(200).nullish(),
  flag: z.enum(["normal", "high", "low"]).nullish(),
  /** The patient's age and sex only when the report itself prints them. */
  patientAge: z.number().int().min(0).max(120).nullish(),
  patientSex: z.enum(["male", "female"]).nullish(),
  /**
   * True only when the report itself prints a critical / panic marker on this
   * row. It can add escalation, never remove it; it is not a diagnosis.
   *
   * Deliberately lenient: this field is extra context, so a model that answers
   * "yes" or "maybe" must not make the whole row fail validation and disappear.
   * Anything that is not clearly true becomes absent.
   */
  printedCritical: z
    .unknown()
    .transform((v) => (v === true || v === "true" || v === "yes" ? true : undefined))
    .optional(),
  reportDate: z.string().trim().max(40).nullish(),
  /**
   * Server-set post-grounding annotation (never trusted from model
   * output; grounding overwrites it): whether this row's printed value
   * was found on its own row in the source text. Absent = not checked
   * (legacy rows and direct callers).
   */
  valueGrounded: z.boolean().optional(),
  source: z.string().trim().max(160).nullish(),
  sourceLab: z.string().trim().max(160).nullish(),
  sourceCountry: z.string().trim().max(80).nullish(),
});

export const extractedLabsSchema = z.array(extractedLabSchema).max(250);
export type ExtractedLab = z.infer<typeof extractedLabSchema>;

export type NormalizedLab = {
  test: string;
  canonicalName: string;
  value: number;
  unit?: string;
  /**
   * T4.4: the unit as UCUM, when it could be read. `unit` is what is stored and
   * displayed; this is the machine-readable form.
   */
  ucumUnit?: string;
  /**
   * T4.4: `value` expressed in the curated row's canonical UCUM unit, for
   * cross-report trends. Absent when no curated conversion makes it comparable.
   */
  canonicalValue?: number;
  refMin?: number;
  refMax?: number;
  flag: "normal" | "high" | "low" | "unknown";
  /**
   * Grounding verdict carried from extraction (R01): false when the
   * value was not found on its own row in the source text. Ungrounded
   * rows keep flag "unknown" and no canonical (trend) value.
   */
  valueGrounded?: boolean;
  /** The flag the document itself printed, captured but never trusted alone. */
  flagAsPrinted?: "normal" | "high" | "low";
  /** True when the printed flag disagrees with the one computed from the range. */
  flagDiscrepancy?: boolean;
  /** The printed range cell, verbatim. */
  refText?: string;
  /** Every band in a multi-band cell, kept even when one is selected. */
  refBands?: Array<{ label: string; text: string; min?: number; max?: number }>;
  /** The band selected because the document printed the patient's age/sex. */
  bandLabel?: string;
  date: Date;
  source: string;
  sourceLab?: string;
  sourceCountry?: string;
  loinc?: string;
  /**
   * P4: review state of the standard code above. A code is shown as mapping
   * provenance, not as a verified fact, until a clinician signs the table off.
   */
  loincReview?: LoincReviewState;
  /**
   * P4: assigned when no curated LOINC code exists. Never shaped like a LOINC
   * code, so a downstream system cannot mistake it for one.
   */
  localCode?: string;
  /** Why this lab has a standard code, a local code, or neither. */
  codingProvenance?: string;
  /** The report itself marked this row critical / panic (never a diagnosis). */
  labMarkedCritical?: boolean;
  original: {
    test: string;
    value: number;
    unit?: string;
    refMin?: number;
    refMax?: number;
  };
  referenceRangeSource: "lab_provided" | "not_provided";
  normalization: {
    version: typeof NORMALIZATION_VERSION;
    /** Whether the mapper matched a curated row (exact alias or context rule). */
    aliasMatched: boolean;
    unitConverted: boolean;
    conversion?: string;
    /** Exact ingest conversion factor (persisted so repeat corrections
     *  never re-derive it from value/original, which drifts after the
     *  first correction - Clinical delta MAJOR). */
    conversionFactor?: number;
    /**
     * `curated_v1` is the table-driven coding pass and the only value that can
     * accompany a `loinc`. `none` means no standard code was claimed.
     */
    loincMapping: "curated_v1" | "none";
    /**
     * T4.3: how the printed name reached its row (exact alias, context rule, or
     * not at all). Stored so every output that shows a LOINC can show its
     * provenance too; rows written before this field report `legacy`.
     */
    mappingMethod: "exact_alias" | "context" | "none";
  };
};

const labVocabulary: string[] = (() => {
  const terms = new Set<string>();
  for (const analyte of analyteTable.analytes) {
    terms.add(analyte.canonicalName.toLowerCase());
    for (const alias of analyte.aliases) terms.add(alias);
  }
  return [...terms];
})();

/**
 * Canonical analyte names the curated table carries. A renamed canonical name
 * would silently turn a coded analyte into a local-coded one, so tests pin the
 * vocabulary against this list.
 */
/**
 * Whether free text names a known lab analyte (canonical name or alias).
 * Short tokens match whole words only so "hb" does not fire inside "cub".
 * Used to tell lab-value questions ("do I have low hemoglobin") apart
 * from condition questions ("do I have anemia").
 */
export function mentionsKnownLab(text: string): boolean {
  const lower = text.toLowerCase();
  const tokens = new Set(lower.split(/[^a-z0-9]+/).filter(Boolean));
  return labVocabulary.some((term) => (term.length > 3 ? lower.includes(term) : tokens.has(term)));
}

const labTermsSortedDesc: string[] = [...labVocabulary].sort((a, b) => b.length - a.length);

/**
 * Remove known lab-analyte phrases from free text (longest first), so what
 * remains reveals whether the user is also naming something else — e.g. a
 * condition smuggled next to a lab ("anemia and low hemoglobin").
 */
export function removeKnownLabTerms(text: string): string {
  let remaining = ` ${text.toLowerCase()} `;
  for (const term of labTermsSortedDesc) {
    if (term.length > 3) {
      remaining = remaining.split(term).join(" ");
    } else {
      // Short aliases match whole words only ("tg" must not eat "stage").
      const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const pattern = new RegExp(`(^|[^a-z0-9])${escaped}([^a-z0-9]|$)`, "g");
      remaining = remaining.replace(pattern, "$1 $2");
    }
  }
  return remaining;
}

function normalizedUnit(value?: string | null) {
  if (!value) return undefined;
  return value
    .trim()
    .replace(/[μu]mol/gi, "µmol")
    .replace(/\s+/g, "")
    .replace(/lit(er|re)/gi, "L");
}

export function unitKey(value?: string) {
  return value?.toLowerCase().replace("μ", "µ");
}

function finiteDate(value?: string | null, fallback = new Date()) {
  // Ambiguous locale dates (for example 01/02/2026) are deliberately rejected.
  if (!value || !/^\d{4}-\d{2}-\d{2}(?:T|$)/.test(value)) return fallback;
  // R07: strict calendar round-trip — 2026-02-30 must not roll into March.
  const parts = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  if (parts) {
    const y = Number(parts[1]);
    const mo = Number(parts[2]);
    const d = Number(parts[3]);
    const probe = new Date(Date.UTC(y, mo - 1, d));
    if (
      probe.getUTCFullYear() !== y ||
      probe.getUTCMonth() !== mo - 1 ||
      probe.getUTCDate() !== d
    ) {
      return fallback;
    }
  }
  const parsed = new Date(value);
  return Number.isNaN(parsed.valueOf()) ? fallback : parsed;
}

function rounded(value: number) {
  return Number(value.toPrecision(8));
}

export function normalizeLab(lab: ExtractedLab, fallbackDate = new Date()): NormalizedLab {
  const originalUnit = normalizedUnit(lab.unit);
  const mapping = mapPrintedName(lab.test, { unit: originalUnit });
  const row = mapping.analyte;
  // T4.4: the conversion comes from the curated table, never from code. `to`
  // is the row's own UCUM unit (the loader enforces it).
  const conversion = row?.conversions.find(
    (entry) => unitKey(entry.from) === unitKey(originalUnit ?? ""),
  );
  const canonicalUnit = row?.ucumUnit;
  const shouldConvert = Boolean(conversion && canonicalUnit);
  const factor = conversion?.factor ?? 1;

  // T4.5: the printed range text, when the document provides it, is the source
  // of the bounds; the model's numeric fields are only a fallback. A multi-band
  // cell is resolved only when the document printed the patient's age or sex.
  const parsedRange = parsePrintedRange(lab.refText ?? "");
  const band = parsedRange.bands
    ? selectBand(parsedRange.bands, { age: lab.patientAge, sex: lab.patientSex })
    : null;
  const parsedMin = band?.min ?? parsedRange.min;
  const parsedMax = band?.max ?? parsedRange.max;
  const sourceMin = parsedMin ?? lab.refMin;
  const sourceMax = parsedMax ?? lab.refMax;

  const convertedMin = sourceMin == null ? undefined : rounded(sourceMin * factor);
  const convertedMax = sourceMax == null ? undefined : rounded(sourceMax * factor);
  // A reversed printed interval is still an interval: order it rather than
  // emitting low > high (invalid FHIR) or inverting the flag. The verbatim
  // values stay in `original` as provenance.
  const reversed = convertedMin != null && convertedMax != null && convertedMin > convertedMax;
  const refMin = reversed ? convertedMax : convertedMin;
  const refMax = reversed ? convertedMin : convertedMax;
  const value = rounded(lab.value * factor);
  const unit = shouldConvert ? canonicalUnit : originalUnit;
  const ucumUnit = toUcumUnit(unit) ?? undefined;
  // The trending value is only comparable when the stored unit really is the
  // row's canonical unit; otherwise it stays absent and trends keep the series
  // separate rather than mixing units.
  // R01: an ungrounded value never enters cross-report comparison.
  const ungrounded = lab.valueGrounded === false;
  const canonicalValue = ungrounded
    ? undefined
    : ucumUnit !== undefined && canonicalUnit !== undefined && ucumUnit === canonicalUnit
      ? value
      : undefined;

  // A multi-band cell with no printed age/sex cannot be reduced to one range:
  // the flag is unknown, every band stays visible in refText/refBands.
  const bandUnresolved = Boolean(parsedRange.bands && !band);

  // The printed numeric interval is the only source of the flag.
  // When a numeric range is printed, the flag is recomputed deterministically
  // from it (N2: never trust a flag printed without a range). When no range is
  // provided by the source document the flag is `unknown` — never an extracted
  // flag; a flag without a range would let the model invent one.
  const computedFlag = bandUnresolved
    ? "unknown"
    : refMin != null && value < refMin
      ? "low"
      : refMax != null && value > refMax
        ? "high"
        : refMin != null || refMax != null
          ? "normal"
          : "unknown";
  // R01: a value not grounded in its own source row earns no computed
  // flag — the row stays visible for review but claims nothing.
  const flag = ungrounded ? "unknown" : computedFlag;

  // The document's own flag is provenance, not a source of truth: it is kept so
  // a disagreement can be shown, and it never changes the computed flag.
  const flagAsPrinted = lab.flag ?? undefined;
  const flagDiscrepancy =
    flagAsPrinted !== undefined && flag !== "unknown" && flagAsPrinted !== flag;

  const coding = codingForMapping(mapping);

  return {
    test: lab.test,
    canonicalName: mapping.analyte?.canonicalName ?? lab.test.trim(),
    value,
    unit,
    ucumUnit,
    canonicalValue,
    refMin,
    refMax,
    refText: parsedRange.refText || undefined,
    refBands: parsedRange.bands,
    bandLabel: band?.label,
    flag,
    valueGrounded: lab.valueGrounded,
    flagAsPrinted,
    flagDiscrepancy,
    date: finiteDate(lab.reportDate, fallbackDate),
    source: lab.source?.trim() || "ocr",
    sourceLab: lab.sourceLab?.trim() || undefined,
    sourceCountry: lab.sourceCountry?.trim() || undefined,
    loinc: coding.loinc,
    loincReview: coding.loincReview,
    localCode: coding.localCode,
    codingProvenance: coding.provenance,
    labMarkedCritical: lab.printedCritical === true ? true : undefined,
    original: {
      test: lab.test,
      value: lab.value,
      unit: originalUnit,
      refMin: lab.refMin ?? undefined,
      refMax: lab.refMax ?? undefined,
    },
    referenceRangeSource: refMin != null || refMax != null ? "lab_provided" : "not_provided",
    normalization: {
      version: NORMALIZATION_VERSION,
      aliasMatched: Boolean(mapping.analyte),
      unitConverted: shouldConvert,
      conversion: conversion ? `${conversion.from} to ${conversion.to}` : undefined,
      conversionFactor: shouldConvert ? factor : undefined,
      loincMapping: coding.loincMapping,
      mappingMethod: mapping.method,
    },
  };
}

export function normalizeLabs(labs: ExtractedLab[], fallbackDate = new Date()) {
  return labs.map((lab) => normalizeLab(lab, fallbackDate));
}

export function parseJsonArray(text: string): unknown {
  const unfenced = text
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/, "");
  const start = unfenced.indexOf("[");
  const end = unfenced.lastIndexOf("]");
  if (start === -1 || end < start) throw new Error("Model response did not contain a JSON array");
  return JSON.parse(unfenced.slice(start, end + 1));
}
