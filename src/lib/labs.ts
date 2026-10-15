import { z } from "zod";
import { resolveAnalyteCoding, type LoincReviewState } from "./loinc.ts";

export const extractedLabSchema = z.object({
  test: z.string().trim().min(1).max(160),
  value: z.number().finite(),
  unit: z.string().trim().max(40).nullish(),
  refMin: z.number().finite().nullish(),
  refMax: z.number().finite().nullish(),
  flag: z.enum(["normal", "high", "low"]).nullish(),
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
  original: {
    test: string;
    value: number;
    unit?: string;
    refMin?: number;
    refMax?: number;
  };
  referenceRangeSource: "lab_provided" | "not_provided";
  normalization: {
    version: "2026-08-31";
    aliasMatched: boolean;
    unitConverted: boolean;
    conversion?: string;
    loincMapping: "curated_table" | "none";
  };
};

type Definition = {
  canonicalName: string;
  aliases: string[];
  canonicalUnit?: string;
  conversions?: Record<string, { factor: number; label: string }>;
};

const definitions: Definition[] = [
  {
    canonicalName: "Hemoglobin",
    aliases: ["hemoglobin", "haemoglobin", "hb", "hgb"],
    canonicalUnit: "g/dL",
  },
  {
    canonicalName: "Glucose",
    // Indian printouts name glucose by collection: RBS (random blood sugar),
    // GRBS (glucometer/random), PPBS (post-prandial), BSL (blood sugar level).
    // They are all the same measurement, so they map to one series.
    aliases: [
      "glucose",
      "blood glucose",
      "fasting glucose",
      "fasting blood sugar",
      "fbs",
      "rbs",
      "grbs",
      "ppbs",
      "bsl",
      "blood sugar",
      "blood sugar random",
      "random blood sugar",
      "blood sugar fasting",
      "post prandial blood sugar",
      "postprandial blood sugar",
    ],
    canonicalUnit: "mmol/L",
    conversions: { "mg/dl": { factor: 1 / 18.0182, label: "mg/dL to mmol/L (glucose)" } },
  },
  {
    canonicalName: "Total Cholesterol",
    aliases: ["cholesterol", "total cholesterol", "cholesterol total"],
    canonicalUnit: "mmol/L",
    conversions: { "mg/dl": { factor: 1 / 38.67, label: "mg/dL to mmol/L (cholesterol)" } },
  },
  {
    canonicalName: "LDL Cholesterol",
    aliases: ["ldl", "ldl-c", "ldl cholesterol"],
    canonicalUnit: "mmol/L",
    conversions: { "mg/dl": { factor: 1 / 38.67, label: "mg/dL to mmol/L (cholesterol)" } },
  },
  {
    canonicalName: "HDL Cholesterol",
    aliases: ["hdl", "hdl-c", "hdl cholesterol"],
    canonicalUnit: "mmol/L",
    conversions: { "mg/dl": { factor: 1 / 38.67, label: "mg/dL to mmol/L (cholesterol)" } },
  },
  {
    canonicalName: "Triglycerides",
    aliases: ["triglyceride", "triglycerides", "tg"],
    canonicalUnit: "mmol/L",
    conversions: { "mg/dl": { factor: 1 / 88.57, label: "mg/dL to mmol/L (triglycerides)" } },
  },
  {
    canonicalName: "Creatinine",
    aliases: ["creatinine", "serum creatinine", "creat", "s creat"],
    canonicalUnit: "µmol/L",
    conversions: { "mg/dl": { factor: 88.4, label: "mg/dL to µmol/L (creatinine)" } },
  },
  {
    canonicalName: "Potassium",
    // "S. K+" folds to "s k+" before lookup (dots become spaces).
    aliases: [
      "potassium",
      "serum potassium",
      "s potassium",
      "plasma potassium",
      "k",
      "k+",
      "s k",
      "s k+",
      "serum k",
      "serum k+",
      "plasma k",
      "plasma k+",
    ],
    canonicalUnit: "mmol/L",
  },
  {
    canonicalName: "Sodium",
    aliases: [
      "sodium",
      "serum sodium",
      "s sodium",
      "plasma sodium",
      "na",
      "na+",
      "s na",
      "s na+",
      "serum na",
      "serum na+",
      "plasma na",
      "plasma na+",
    ],
    canonicalUnit: "mmol/L",
  },
  {
    canonicalName: "Vitamin D",
    // Printed forms seen on Indian lab printouts, e.g. "Vitamin D 25-OH".
    aliases: [
      "vitamin d",
      "vitamin d 25-oh",
      "vitamin d 25 oh",
      "25-oh vitamin d",
      "25 hydroxy vitamin d",
      "25(oh)d",
    ],
    canonicalUnit: "nmol/L",
    conversions: { "ng/ml": { factor: 2.496, label: "ng/mL to nmol/L (25-hydroxy vitamin D)" } },
  },
  {
    canonicalName: "HbA1c",
    aliases: ["hba1c", "hemoglobin a1c", "haemoglobin a1c", "glycated hemoglobin"],
    canonicalUnit: "%",
  },
  { canonicalName: "TSH", aliases: ["tsh", "thyroid stimulating hormone"] },
  {
    canonicalName: "Platelets",
    aliases: ["platelet", "platelets", "platelet count", "plt"],
  },
  {
    canonicalName: "White Blood Cell Count",
    aliases: ["white blood cell count", "white blood cells", "wbc", "wbc count"],
  },
];

const aliasMap = new Map(
  definitions.flatMap((definition) =>
    definition.aliases.map((alias) => [alias, definition] as const),
  ),
);

const labVocabulary: string[] = definitions.flatMap((definition) => [
  definition.canonicalName.toLowerCase(),
  ...definition.aliases,
]);

/**
 * Canonical analyte names the normalizer can produce. The curated LOINC table
 * must only reference these names; `tests/loinc-curation.test.mjs` asserts the
 * two never drift apart, because a renamed canonical name would otherwise
 * silently turn a coded analyte into a local-coded one.
 */
export const LAB_CANONICAL_NAMES: readonly string[] = definitions.map(
  (definition) => definition.canonicalName,
);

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

const labTermsSortedDesc: string[] = (() => {
  const terms = new Set<string>();
  for (const definition of definitions) {
    terms.add(definition.canonicalName.toLowerCase());
    for (const alias of definition.aliases) terms.add(alias);
  }
  return [...terms].sort((a, b) => b.length - a.length);
})();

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

function normalizedName(value: string) {
  return value.toLowerCase().replace(/[._]/g, " ").replace(/\s+/g, " ").trim();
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
  const definition = aliasMap.get(normalizedName(lab.test));
  const originalUnit = normalizedUnit(lab.unit);
  const conversion = definition?.conversions?.[unitKey(originalUnit) ?? ""];
  const shouldConvert = Boolean(conversion && definition?.canonicalUnit);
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

  const coding = resolveAnalyteCoding({
    canonicalName: definition?.canonicalName ?? lab.test.trim(),
    test: lab.test,
    aliasMatched: Boolean(definition),
  });

  return {
    test: lab.test,
    canonicalName: definition?.canonicalName ?? lab.test.trim(),
    value,
    unit: shouldConvert ? definition?.canonicalUnit : originalUnit,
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
      version: "2026-08-31",
      aliasMatched: Boolean(definition),
      unitConverted: shouldConvert,
      conversion: conversion?.label,
      loincMapping: coding.loincMapping,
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
