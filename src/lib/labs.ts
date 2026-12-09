// P4 T4.2 — the normalizer, now driven by the mapping engine.
//
// `normalizeLab` is the only path from an extracted row to a stored lab. The
// name goes through `mapPrintedName` (fail-closed, exact) and the units go
// through UNIT_POLICY below; an unrecognised name keeps its printed text as the
// canonical name, claims no standard code, and says so in the provenance.
import { z } from "zod";

import { analyteTable } from "./analyte-table.ts";
import { mapPrintedName } from "./analyte-mapper.ts";
import { codingForMapping, type LoincReviewState } from "./loinc.ts";

export const extractedLabSchema = z.object({
  test: z.string().trim().min(1).max(160),
  value: z.number().finite(),
  unit: z.string().trim().max(40).nullish(),
  refMin: z.number().finite().nullish(),
  refMax: z.number().finite().nullish(),
  flag: z.enum(["normal", "high", "low"]).nullish(),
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
  refMin?: number;
  refMax?: number;
  flag: "normal" | "high" | "low" | "unknown";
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
    version: "2026-10-15";
    /** Whether the mapper matched a curated row (exact alias or context rule). */
    aliasMatched: boolean;
    unitConverted: boolean;
    conversion?: string;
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

type UnitPolicy = {
  /** The unit a converted value is stored in. */
  canonicalUnit?: string;
  /** Printed unit (lowercased) -> conversion into `canonicalUnit`. */
  conversions?: Record<string, { factor: number; label: string }>;
};

/**
 * Unit and conversion policy, keyed by the curated table's canonical name.
 *
 * The table carries each row's UCUM unit but not the conversion factors yet;
 * moving these into the table is T4.4. A matched row with no policy here is
 * never converted: its printed unit is stored exactly as printed. Unmapped
 * names never convert either.
 */
export const UNIT_POLICY: Readonly<Record<string, UnitPolicy>> = {
  Hemoglobin: { canonicalUnit: "g/dL" },
  Glucose: {
    canonicalUnit: "mmol/L",
    conversions: { "mg/dl": { factor: 1 / 18.0182, label: "mg/dL to mmol/L (glucose)" } },
  },
  "Total Cholesterol": {
    canonicalUnit: "mmol/L",
    conversions: { "mg/dl": { factor: 1 / 38.67, label: "mg/dL to mmol/L (cholesterol)" } },
  },
  "LDL Cholesterol": {
    canonicalUnit: "mmol/L",
    conversions: { "mg/dl": { factor: 1 / 38.67, label: "mg/dL to mmol/L (cholesterol)" } },
  },
  "HDL Cholesterol": {
    canonicalUnit: "mmol/L",
    conversions: { "mg/dl": { factor: 1 / 38.67, label: "mg/dL to mmol/L (cholesterol)" } },
  },
  Triglycerides: {
    canonicalUnit: "mmol/L",
    conversions: { "mg/dl": { factor: 1 / 88.57, label: "mg/dL to mmol/L (triglycerides)" } },
  },
  Creatinine: {
    canonicalUnit: "µmol/L",
    conversions: { "mg/dl": { factor: 88.4, label: "mg/dL to µmol/L (creatinine)" } },
  },
  Potassium: { canonicalUnit: "mmol/L" },
  Sodium: { canonicalUnit: "mmol/L" },
  "Vitamin D": {
    canonicalUnit: "nmol/L",
    conversions: { "ng/ml": { factor: 2.496, label: "ng/mL to nmol/L (25-hydroxy vitamin D)" } },
  },
  HbA1c: { canonicalUnit: "%" },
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
export const LAB_CANONICAL_NAMES: readonly string[] = [
  ...new Set(analyteTable.analytes.map((analyte) => analyte.canonicalName)),
];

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

function unitKey(value?: string) {
  return value?.toLowerCase().replace("μ", "µ");
}

function finiteDate(value?: string | null, fallback = new Date()) {
  // Ambiguous locale dates (for example 01/02/2026) are deliberately rejected.
  if (!value || !/^\d{4}-\d{2}-\d{2}(?:T|$)/.test(value)) return fallback;
  const parsed = new Date(value);
  return Number.isNaN(parsed.valueOf()) ? fallback : parsed;
}

function rounded(value: number) {
  return Number(value.toPrecision(8));
}

export function normalizeLab(lab: ExtractedLab, fallbackDate = new Date()): NormalizedLab {
  const originalUnit = normalizedUnit(lab.unit);
  const mapping = mapPrintedName(lab.test, { unit: originalUnit });
  const policy = mapping.analyte ? UNIT_POLICY[mapping.analyte.canonicalName] : undefined;
  const conversion = policy?.conversions?.[unitKey(originalUnit) ?? ""];
  const shouldConvert = Boolean(conversion && policy?.canonicalUnit);
  const factor = conversion?.factor ?? 1;
  const refMin = lab.refMin == null ? undefined : rounded(lab.refMin * factor);
  const refMax = lab.refMax == null ? undefined : rounded(lab.refMax * factor);
  const value = rounded(lab.value * factor);

  // The printed numeric interval is the only source of the flag.
  // When a numeric range is printed, the flag is recomputed deterministically
  // from it (N2: never trust a flag printed without a range). When no range is
  // provided by the source document the flag is `unknown` — never an extracted
  // flag; a flag without a range would let the model invent one.
  const flag =
    refMin != null && value < refMin
      ? "low"
      : refMax != null && value > refMax
        ? "high"
        : refMin != null || refMax != null
          ? "normal"
          : "unknown";

  const coding = codingForMapping(mapping);

  return {
    test: lab.test,
    canonicalName: mapping.analyte?.canonicalName ?? lab.test.trim(),
    value,
    unit: shouldConvert ? policy?.canonicalUnit : originalUnit,
    refMin,
    refMax,
    flag,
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
    referenceRangeSource:
      lab.refMin != null || lab.refMax != null ? "lab_provided" : "not_provided",
    normalization: {
      version: "2026-10-15",
      aliasMatched: Boolean(mapping.analyte),
      unitConverted: shouldConvert,
      conversion: conversion?.label,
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
