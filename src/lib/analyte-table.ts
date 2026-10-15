// P4 T4.1 - the curated analyte table.
//
// One row per reportable analyte, loaded from src/data/analytes.v1.json and
// validated at module load. The loader is deliberately strict and fail-closed:
//
//   - A row must carry a LOINC code or explicitly say it has none; nothing is
//     guessed at runtime.
//   - A critical bound may exist only together with a citation (sourceRefs that
//     resolve to a source with a URL), a unit and a basis string. A bound with
//     no citation is a load-time error, not a warning.
//   - Aliases must be unique across analytes, so resolving a printed name can
//     never depend on row order.
//
// The mapping engine (T4.2) uses findAnalyteByName() to turn a printed name into
// a row. Unknown names return null: the caller then records a local code and
// provenance instead of inventing a mapping.
import { z } from "zod";

import rawTable from "../data/analytes.v1.json" with { type: "json" };

export const ANALYTE_SPECIMENS = [
  "serum_or_plasma",
  "whole_blood",
  "platelet_poor_plasma",
  "urine",
] as const;

const sourceSchema = z.object({
  name: z.string().min(1),
  url: z.url(),
  retrieved: z.string().min(4),
});

const conversionSchema = z.object({
  from: z.string().min(1),
  to: z.string().min(1),
  factor: z.number().finite().positive(),
  source: z.string().min(1),
});

const analyteSchema = z.object({
  slug: z.string().regex(/^[a-z0-9_]+$/),
  localCode: z.string().regex(/^MC-[A-Z0-9-]+$/),
  canonicalName: z.string().min(1),
  displayName: z.string().min(1),
  aliases: z.array(z.string().min(1)).min(1),
  specimen: z.enum(ANALYTE_SPECIMENS),
  scale: z.enum(["Qn", "Ord", "Nom", "SemiQn"]),
  method: z.string().min(1).nullable(),
  ucumUnit: z.string().min(1),
  displayUnitIN: z.string().min(1),
  loinc: z
    .string()
    .regex(/^\d{1,5}-\d$/)
    .nullable(),
  loincLongName: z.string().min(1).nullable(),
  loincComponent: z.string().min(1).nullable(),
  loincProperty: z.string().min(1).nullable(),
  conversions: z.array(conversionSchema),
  criticalUnit: z.string().min(1).nullable(),
  criticalLow: z.number().finite().nullable(),
  criticalHigh: z.number().finite().nullable(),
  criticalBasis: z.string().min(1).nullable(),
  sourceRefs: z.array(z.string().min(1)),
  notes: z.string().min(1).nullable(),
});

export type Analyte = z.infer<typeof analyteSchema>;

const tableSchema = z.object({
  schemaVersion: z.literal(1),
  name: z.string().min(1),
  description: z.string().min(1),
  review: z.object({
    status: z.enum(["draft", "single_checked", "double_checked", "clinically_reviewed"]),
    firstPass: z.string().min(1),
    secondPass: z.string().min(1),
    boundsPolicy: z.string().min(1),
    conversions: z.string().min(1),
  }),
  sources: z.record(z.string().min(1), sourceSchema),
  analytes: z.array(analyteSchema).min(60),
});

export type AnalyteTable = z.infer<typeof tableSchema>;

/**
 * The normalization a printed name gets before it is looked up. It must match
 * the normalizer in ./labs.ts: lowercase, dots and underscores become spaces,
 * runs of whitespace collapse. Table aliases are stored in this form.
 */
export function normalizeAnalyteName(value: string): string {
  return value.toLowerCase().replace(/[._]/g, " ").replace(/\s+/g, " ").trim();
}

export class AnalyteTableError extends Error {}

/**
 * Structural rules that zod cannot express. Exported so the tests can drive the
 * failure paths with a deliberately broken copy of the table.
 */
export function validateAnalyteTable(table: AnalyteTable): void {
  const seen = {
    slug: new Map<string, string>(),
    localCode: new Map<string, string>(),
    loinc: new Map<string, string>(),
    alias: new Map<string, string>(),
  };

  for (const analyte of table.analytes) {
    for (const field of ["slug", "localCode"] as const) {
      const previous = seen[field].get(analyte[field]);
      if (previous !== undefined) {
        throw new AnalyteTableError(
          `duplicate ${field} ${analyte[field]} (${previous} and ${analyte.displayName})`,
        );
      }
      seen[field].set(analyte[field], analyte.displayName);
    }

    if (analyte.loinc) {
      const previous = seen.loinc.get(analyte.loinc);
      if (previous !== undefined) {
        throw new AnalyteTableError(
          `LOINC ${analyte.loinc} is mapped twice (${previous} and ${analyte.displayName})`,
        );
      }
      seen.loinc.set(analyte.loinc, analyte.displayName);
      if (!analyte.loincLongName) {
        throw new AnalyteTableError(`${analyte.localCode}: a LOINC code without its long name`);
      }
    }

    for (const alias of analyte.aliases) {
      if (normalizeAnalyteName(alias) !== alias) {
        throw new AnalyteTableError(
          `${analyte.localCode}: alias "${alias}" is not in normalized form`,
        );
      }
      const previous = seen.alias.get(alias);
      if (previous !== undefined) {
        throw new AnalyteTableError(
          `alias "${alias}" is claimed by ${previous} and ${analyte.displayName}`,
        );
      }
      seen.alias.set(alias, analyte.displayName);
    }

    const hasBound = analyte.criticalLow !== null || analyte.criticalHigh !== null;
    if (hasBound) {
      if (analyte.criticalUnit === null) {
        throw new AnalyteTableError(
          `${analyte.localCode}: a critical bound without a unit is not comparable`,
        );
      }
      if (analyte.criticalBasis === null) {
        throw new AnalyteTableError(
          `${analyte.localCode}: a critical bound without a recorded basis`,
        );
      }
      if (analyte.sourceRefs.length === 0) {
        throw new AnalyteTableError(`${analyte.localCode}: a critical bound with no cited source`);
      }
    }
    for (const ref of analyte.sourceRefs) {
      if (!(ref in table.sources)) {
        throw new AnalyteTableError(
          `${analyte.localCode}: sourceRef "${ref}" is not in the source list`,
        );
      }
    }
    if (
      analyte.criticalLow !== null &&
      analyte.criticalHigh !== null &&
      analyte.criticalLow >= analyte.criticalHigh
    ) {
      throw new AnalyteTableError(`${analyte.localCode}: low bound is not below the high bound`);
    }
    if (
      analyte.criticalLow === null &&
      analyte.criticalHigh === null &&
      analyte.criticalBasis !== null
    ) {
      throw new AnalyteTableError(`${analyte.localCode}: a basis without a bound`);
    }
  }
}

export const analyteTable: AnalyteTable = (() => {
  const parsed = tableSchema.parse(rawTable);
  validateAnalyteTable(parsed);
  return parsed;
})();

const byLocalCode = new Map(analyteTable.analytes.map((a) => [a.localCode, a]));
const byLoinc = new Map(
  analyteTable.analytes.filter((a) => a.loinc).map((a) => [a.loinc as string, a]),
);
const byAlias = new Map<string, Analyte>();
const byCanonicalName = new Map<string, Analyte[]>();
for (const analyte of analyteTable.analytes) {
  for (const alias of analyte.aliases) byAlias.set(alias, analyte);
  byAlias.set(normalizeAnalyteName(analyte.canonicalName), analyte);
  const group = byCanonicalName.get(analyte.canonicalName) ?? [];
  group.push(analyte);
  byCanonicalName.set(analyte.canonicalName, group);
}

export function getAnalyteByLocalCode(localCode: string): Analyte | null {
  return byLocalCode.get(localCode) ?? null;
}

export function getAnalyteByLoinc(loinc: string): Analyte | null {
  return byLoinc.get(loinc) ?? null;
}

/**
 * Every analyte that shares a canonical name (glucose fasting / post-meal /
 * random are one series, three rows).
 */
export function getAnalytesByCanonicalName(canonicalName: string): Analyte[] {
  return byCanonicalName.get(canonicalName) ?? [];
}

/**
 * Resolve a printed test name to exactly one analyte. Exact alias match only:
 * a name that is not in the table returns null, and the caller must record that
 * as an unmapped row rather than guessing a nearby analyte.
 */
export function findAnalyteByName(printedName: string): Analyte | null {
  const normalized = normalizeAnalyteName(printedName);
  if (!normalized) return null;
  return byAlias.get(normalized) ?? null;
}

/** Canonical names of every analyte that carries a cited critical bound. */
export function analytesWithCriticalBounds(): Analyte[] {
  return analyteTable.analytes.filter((a) => a.criticalLow !== null || a.criticalHigh !== null);
}
