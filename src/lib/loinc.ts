/**
 * P4 — curated LOINC table.
 *
 * Non-negotiable: a LOINC code is never invented or model-supplied. A code may
 * only leave this product when it is written in this file, and an analyte that
 * is not in this file carries no LOINC code at all — it gets a MediClarity
 * local code and a provenance record that says so.
 *
 * Why the codes live here instead of inline next to the aliases: the alias list
 * and the terminology mapping answer different questions ("did we recognise
 * this name?" vs "which standard concept is this?"). Splitting them means a
 * reviewer can sign off the terminology mapping without reading the parser, and
 * `tests/loinc-curation.test.mjs` can assert the two never drift apart.
 *
 * Review state: every entry is `provisional_unreviewed`. No clinician or
 * terminologist has signed these mappings off yet — that sign-off is queued for
 * a human in docs/agent/HUMAN_ACTIONS.md. The state travels with the value
 * (see `loincReview` on a normalized lab) so no surface has to guess whether a
 * code was checked. `tests/loinc-curation.test.mjs` enforces that an entry
 * cannot claim `clinician_reviewed` without naming the reviewer and the date.
 */

export type LoincReviewState = "provisional_unreviewed" | "clinician_reviewed";

export type CuratedLoincEntry = {
  /** Must match a canonical name in src/lib/labs.ts `definitions`. */
  analyte: string;
  /** LOINC code, exactly as published, e.g. "718-7". */
  loinc: string;
  /** LOINC long common name. Display only; never used for matching. */
  longCommonName: string;
  review: {
    state: LoincReviewState;
    /** Required when state is `clinician_reviewed`. */
    reviewer?: string;
    /** ISO date. Required when state is `clinician_reviewed`. */
    reviewedOn?: string;
    note: string;
  };
  source: string;
};

const PROVISIONAL_NOTE =
  "Code transcribed from the public LOINC listing; the analyte mapping has not been signed off by a clinician or terminologist.";

const SOURCE = "LOINC public listing (loinc.org)";

export const CURATED_LOINC: readonly CuratedLoincEntry[] = [
  {
    analyte: "Hemoglobin",
    loinc: "718-7",
    longCommonName: "Hemoglobin [Mass/volume] in Blood",
    review: { state: "provisional_unreviewed", note: PROVISIONAL_NOTE },
    source: SOURCE,
  },
  {
    analyte: "Glucose",
    loinc: "2345-7",
    longCommonName: "Glucose [Mass/volume] in Serum or Plasma",
    review: { state: "provisional_unreviewed", note: PROVISIONAL_NOTE },
    source: SOURCE,
  },
  {
    analyte: "Total Cholesterol",
    loinc: "2093-3",
    longCommonName: "Cholesterol [Mass/volume] in Serum or Plasma",
    review: { state: "provisional_unreviewed", note: PROVISIONAL_NOTE },
    source: SOURCE,
  },
  {
    analyte: "LDL Cholesterol",
    loinc: "13457-7",
    longCommonName: "Cholesterol in LDL [Mass/volume] in Serum or Plasma by calculation",
    review: { state: "provisional_unreviewed", note: PROVISIONAL_NOTE },
    source: SOURCE,
  },
  {
    analyte: "HDL Cholesterol",
    loinc: "2085-9",
    longCommonName: "Cholesterol in HDL [Mass/volume] in Serum or Plasma",
    review: { state: "provisional_unreviewed", note: PROVISIONAL_NOTE },
    source: SOURCE,
  },
  {
    analyte: "Triglycerides",
    loinc: "2571-8",
    longCommonName: "Triglyceride [Mass/volume] in Serum or Plasma",
    review: { state: "provisional_unreviewed", note: PROVISIONAL_NOTE },
    source: SOURCE,
  },
  {
    analyte: "Creatinine",
    loinc: "2160-0",
    longCommonName: "Creatinine [Mass/volume] in Serum or Plasma",
    review: { state: "provisional_unreviewed", note: PROVISIONAL_NOTE },
    source: SOURCE,
  },
  {
    analyte: "HbA1c",
    loinc: "4548-4",
    longCommonName: "Hemoglobin A1c/Hemoglobin.total in Blood",
    review: { state: "provisional_unreviewed", note: PROVISIONAL_NOTE },
    source: SOURCE,
  },
  {
    analyte: "TSH",
    loinc: "3016-3",
    longCommonName: "Thyrotropin [Units/volume] in Serum or Plasma",
    review: { state: "provisional_unreviewed", note: PROVISIONAL_NOTE },
    source: SOURCE,
  },
  {
    analyte: "Platelets",
    loinc: "777-3",
    longCommonName: "Platelets [#/volume] in Blood by Automated count",
    review: { state: "provisional_unreviewed", note: PROVISIONAL_NOTE },
    source: SOURCE,
  },
  {
    analyte: "White Blood Cell Count",
    loinc: "6690-2",
    longCommonName: "Leukocytes [#/volume] in Blood by Automated count",
    review: { state: "provisional_unreviewed", note: PROVISIONAL_NOTE },
    source: SOURCE,
  },
  // Deliberately absent: Vitamin D (25-OH). Its canonical unit conversion is
  // still under review and no code is claimed rather than claiming a wrong one.
];

const byAnalyte = new Map(CURATED_LOINC.map((entry) => [entry.analyte, entry] as const));

/** LOINC short code shape: 1-5 digits, a dash, one check digit. */
export const LOINC_PATTERN = /^\d{1,5}-\d$/;

export function lookupCuratedLoinc(analyte: string): CuratedLoincEntry | undefined {
  return byAnalyte.get(analyte);
}

/**
 * Prefix for codes MediClarity assigns to analytes with no curated LOINC code.
 * The prefix is deliberately not shaped like a LOINC code so it can never be
 * mistaken for one by a downstream system.
 */
export const LOCAL_CODE_PREFIX = "MC-LOCAL";

function slug(value: string) {
  const clean = value
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return (clean || "analyte").slice(0, 28);
}

/** FNV-1a (32-bit). Deterministic, dependency-free, identical on client and server. */
function fnv1a(value: string) {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

/**
 * Local code for an analyte with no reviewed standard code. Stable for a given
 * name so the same analyte always reports the same code, and derived only from
 * the name so it can never encode patient data.
 */
export function localAnalyteCode(name: string): string {
  const normalized = name.trim().toLowerCase().replace(/[._]/g, " ").replace(/\s+/g, " ");
  return `${LOCAL_CODE_PREFIX}:${slug(normalized)}-${fnv1a(normalized)}`;
}

export type AnalyteCoding = {
  /** Present only when a curated, transcribed code exists. */
  loinc?: string;
  /** Present only when no curated code exists. */
  localCode?: string;
  loincMapping: "curated_table" | "none";
  /** Review state of the standard code, when one was assigned. */
  loincReview?: LoincReviewState;
  /** Where the code came from, or why none was assigned. */
  provenance: string;
};

/**
 * The single entry point that decides whether an analyte gets a standard code.
 * Anything model-supplied is irrelevant: only the curated table can produce a
 * LOINC code, and an unrecognised analyte always yields a local code instead.
 */
export function resolveAnalyteCoding(input: {
  /** Canonical name after alias resolution. */
  canonicalName: string;
  /** The name as printed on the document, used for the local code. */
  test: string;
  /** Whether an alias matched a known analyte. */
  aliasMatched: boolean;
}): AnalyteCoding {
  const entry = input.aliasMatched ? lookupCuratedLoinc(input.canonicalName) : undefined;
  if (entry) {
    return {
      loinc: entry.loinc,
      loincMapping: "curated_table",
      loincReview: entry.review.state,
      provenance: `${entry.source}; review: ${entry.review.state}`,
    };
  }
  const localCode = localAnalyteCode(input.aliasMatched ? input.canonicalName : input.test);
  return {
    localCode,
    loincMapping: "none",
    provenance: input.aliasMatched
      ? "Known analyte with no curated standard code; MediClarity local code assigned."
      : "Analyte not in the curated vocabulary; MediClarity local code assigned and no standard code claimed.",
  };
}
