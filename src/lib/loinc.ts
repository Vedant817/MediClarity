/**
 * P4 T4.2 — fail-closed LOINC handoff.
 *
 * Non-negotiable (N3): a LOINC code may only leave this product when it is
 * written in the curated analyte table (src/data/analytes.v1.json, loaded and
 * validated by src/lib/analyte-table.ts). The mapping engine never invents
 * one, an LLM is never asked for one, and an analyte the table does not carry
 * gets an explicit MC-UNMAPPED-<hash> local code plus a provenance sentence
 * instead.
 *
 * This module used to carry its own second curated list (`CURATED_LOINC`); T4.2
 * retires it because two sources of truth had already drifted (its LDL row
 * carried the "by calculation" code 13457-7 while the table carries the
 * direct-measurement 2089-1). The table is now the only place a code lives, and
 * this module only translates a mapping result into the stored coding fields.
 *
 * Review state: until the clinical sign-off recorded as HA-007 lands, no code
 * may be described as clinically reviewed anywhere. The table's own
 * `review.status` (`double_checked` means every code was re-derived by an
 * independent pass against the LOINC search service) is mapped onto the
 * per-lab state so a surface can show how far the checking got without having
 * to guess.
 */
import { analyteTable, getAnalytesByCanonicalName } from "./analyte-table.ts";
import { MAPPER_VERSION, type AnalyteMapping, type MappingMethod } from "./analyte-mapper.ts";

/**
 * `clinically_reviewed` is the only state a human can grant. `double_checked`
 * is a data-verification state, not clinical sign-off, and must never be
 * presented as one.
 */
export type LoincReviewState = "provisional_unreviewed" | "double_checked" | "clinically_reviewed";

export type AnalyteCoding = {
  /** Present only when the mapping engine matched a curated row that carries a code. */
  loinc?: string;
  /** Present only when no standard code exists. Never shaped like a LOINC code. */
  localCode?: string;
  /** Which coding pass produced this: only `curated_v1` can carry a code. */
  loincMapping: "curated_v1" | "none";
  /** Review state of the standard code, when one was assigned. */
  loincReview?: LoincReviewState;
  /** Where the code came from, or why none was assigned. */
  provenance: string;
};

/** LOINC short code shape: 1-5 digits, a dash, one check digit. */
export const LOINC_PATTERN = /^\d{1,5}-\d$/;

/**
 * The table-wide review state, expressed as the per-lab state.
 * `clinically_reviewed` is the only table status that means a human signed the
 * mapping off; `draft` / `single_checked` collapse to `provisional_unreviewed`.
 */
export function tableReviewState(): LoincReviewState {
  if (analyteTable.review.status === "clinically_reviewed") return "clinically_reviewed";
  if (analyteTable.review.status === "double_checked") return "double_checked";
  return "provisional_unreviewed";
}

/**
 * The single entry point that turns a mapping result into stored coding fields.
 * A code can only appear here because `mapPrintedName` matched a table row that
 * carries one; nothing else in this function can produce a code.
 */
export function codingForMapping(mapping: AnalyteMapping): AnalyteCoding {
  if (mapping.analyte && mapping.loinc) {
    return {
      loinc: mapping.loinc,
      loincMapping: "curated_v1",
      loincReview: tableReviewState(),
      provenance: mapping.provenance,
    };
  }
  return {
    localCode: mapping.localCode,
    loincMapping: "none",
    provenance: mapping.provenance,
  };
}

/**
 * Whether a stored code is still the curated code for a canonical name. Used on
 * the way out (FHIR) so a code written by an older curation is reported as a
 * provenance note instead of being presented as a standard concept. A canonical
 * name may legitimately carry several codes (glucose fasting / post-meal /
 * random), so membership in the group is the check.
 */
export function isCuratedCodeFor(canonicalName: string, loinc: string): boolean {
  return getAnalytesByCanonicalName(canonicalName).some((analyte) => analyte.loinc === loinc);
}

/** A method reported for a row written before the method was stored. */
export const LEGACY_MAPPING_METHOD = "legacy" as const;
export type ReportedMappingMethod = MappingMethod | typeof LEGACY_MAPPING_METHOD;

export type MappingProvenance = {
  /** `curated_v1` for rows the current mapper produced, `pre-table` otherwise. */
  version: string;
  method: ReportedMappingMethod;
};

/**
 * T4.3: the provenance every output that shows a LOINC must carry with it.
 * Reads the stored method; a row written before T4.3 reports `legacy` rather
 * than inventing the method that produced its code.
 */
export function mappingProvenance(
  normalization?: { mappingMethod?: string | null } | null,
): MappingProvenance {
  const stored = normalization?.mappingMethod;
  const method: ReportedMappingMethod =
    stored === "exact_alias" || stored === "context" || stored === "none"
      ? stored
      : LEGACY_MAPPING_METHOD;
  return { version: method === LEGACY_MAPPING_METHOD ? "pre-table" : MAPPER_VERSION, method };
}
