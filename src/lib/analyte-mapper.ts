/**
 * P4 T4.2 - the fail-closed mapping engine.
 *
 * One job: turn the name a lab printed into either a row of the curated table
 * (src/data/analytes.v1.json) or an explicit "unmapped" local code. The order
 * of the rules is the design:
 *
 *   0. Context overrides. A dipstick unit on a glucose-family or protein name,
 *      a urine section around "Glucose"/"Blood Sugar", a fasting/post-meal/
 *      random section around a bare glucose name, or an absolute-count word or
 *      unit on a bare differential name. These must beat the exact lookup
 *      because the bare names are the aliases of the random/percent rows, and a
 *      urinalysis "Glucose 4+" must never become blood glucose. Section
 *      qualifiers only redirect names that carry no qualifier themselves:
 *      "RBS" under a "FASTING" header still means random.
 *   1. Exact alias. The normalized name is looked up in the table's index.
 *      This is the only rule that binds a name the table literally lists, and
 *      it is exact-match, never fuzzy.
 *   2. Context rules. Qualifiers in the printed name that the table cannot hold
 *      per row: fasting / post-meal / random on a glucose-family name, "free"
 *      on a T4/T3 name. Context runs before the transforms because
 *      "Glucose (Fasting)" must not be flattened into the bare "glucose" alias,
 *      which belongs to the random row.
 *   3. Bounded transforms. Trailing parentheticals and printed method words are
 *      removed, haemo/hemo spellings are unified, punctuation is flattened
 *      ("Glucose, Fasting" -> "glucose fasting") and two-word names are tried
 *      reversed ("Creatinine, Serum" -> "serum creatinine"). Every transform
 *      re-runs the exact lookup; nothing here is fuzzy.
 *   4. Unmapped. `MC-UNMAPPED-<hash of the normalized name>`, no LOINC code,
 *      mapping {method: "none", confidence: 0}, and a provenance sentence.
 *
 * An LLM never participates. A LOINC code can only come from a table row, and
 * the returned row is the row itself, so tests/analyte-mapper.test.mjs can
 * assert the invariant as a property: for arbitrary input, a code is never
 * invented and an unmapped name always carries the MC-UNMAPPED prefix.
 *
 * Out of scope here (recorded for T4.4/T4.6): urine electrolytes print bare
 * "Sodium"/"Potassium" with the same units as serum, and extraction does not
 * yet carry a per-row section, so those rows can still bind the serum analyte.
 * Neither carries a unit difference the mapper can see; the fix is section
 * propagation in extraction, tracked in the ledger.
 */
import {
  findAnalyteByName,
  getAnalyteByLocalCode,
  normalizeAnalyteName,
  type Analyte,
} from "./analyte-table.ts";
import { fnv1a32 } from "./stable-hash.ts";

export const MAPPER_VERSION = "curated_v1" as const;

/** Prefix for names the table does not carry. Deliberately not LOINC-shaped. */
export const UNMAPPED_CODE_PREFIX = "MC-UNMAPPED-";

export type MappingMethod = "exact_alias" | "context" | "none";

export type AnalyteMapping = {
  /** The name exactly as printed on the document. */
  printedName: string;
  /** The normalized form the engine worked from. */
  normalizedName: string;
  /** The candidate string the table matched, when the method is `exact_alias`. */
  matchedCandidate?: string;
  method: MappingMethod;
  /** 1 for an exact alias, 0.9 for a context rule, 0 when unmapped. */
  confidence: number;
  /** The curated row, when one matched. */
  analyte?: Analyte;
  /** Only ever a copy of `analyte.loinc`; undefined when unmapped. */
  loinc?: string;
  loincLongName?: string;
  /** The row's local code, or `MC-UNMAPPED-<hash>`. Never empty. */
  localCode: string;
  /** Human-readable: where the code came from, or why none was assigned. */
  provenance: string;
};

export type MappingContext = {
  /** The section header the row appeared under, when extraction provides one. */
  sectionContext?: string;
  /** The unit as printed, when extraction provides one. */
  unit?: string;
};

/**
 * The small Devanagari word table the playbook allows in place of a full
 * transliteration dependency. Word-level only: a word that is not here stays
 * Devanagari, matches nothing, and fails closed into an unmapped code.
 */
const DEVANAGARI_WORDS: ReadonlyArray<readonly [string, string]> = [
  ["खाली पेट", "fasting"],
  ["पोस्ट प्रांडियल", "post prandial"],
  ["ग्लूकोज़", "glucose"],
  ["ग्लूकोज", "glucose"],
  ["शुगर", "sugar"],
  ["हीमोग्लोबिन", "hemoglobin"],
  ["कोलेस्ट्रॉल", "cholesterol"],
  ["ट्राइग्लिसराइड", "triglycerides"],
  ["कैल्शियम", "calcium"],
  ["सोडियम", "sodium"],
  ["पोटैशियम", "potassium"],
  ["क्लोराइड", "chloride"],
  ["क्रिएटिनिन", "creatinine"],
  ["यूरिया", "urea"],
  ["बिलीरुबिन", "bilirubin"],
  ["एल्ब्यूमिन", "albumin"],
  ["प्रोटीन", "protein"],
  ["थायरॉयड", "thyroid"],
  ["फास्टिंग", "fasting"],
  ["रैंडम", "random"],
  ["विटामिन", "vitamin"],
];

/** NFKC, zero-width removal, Devanagari word table, then the table's normalizer. */
function cleanPrintedName(raw: string): string {
  let value = raw.normalize("NFKC").replace(/[\u200B-\u200D\uFEFF]/g, "");
  for (const [devanagari, latin] of DEVANAGARI_WORDS) {
    value = value.split(devanagari).join(latin);
  }
  return normalizeAnalyteName(value);
}

/** The normalization the engine starts from. Exported for tests and callers. */
export function normalizePrintedName(raw: string): string {
  return cleanPrintedName(raw);
}

const METHOD_QUALIFIER_RE = new RegExp(
  `\\b(?:${[
    "by hexokinase",
    "hexokinase",
    "glucose oxidase",
    "god pod",
    "trinder",
    "by calculation",
    "calculated",
    "calculation",
    "calc",
    "hplc",
    "clia",
    "cmia",
    "eclia",
    "elfa",
    "elisa",
    "by immunoassay",
    "immunoassay",
    "immunoturbidimetry",
    "turbidimetry",
    "nephelometry",
    "photometry",
    "chemiluminescence",
    "chemiluminescent",
    "automated",
    "enzymatic",
    "kinetic",
    "ion selective electrode",
    "ise",
    "biuret",
    "jaffe",
    "method",
  ]
    .map((phrase) => phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join("|")})\\b`,
  "g",
);

function stripTrailingParenthetical(value: string): string | null {
  const next = value.replace(/\s*\([^()]*\)\s*$/, "").trim();
  return next && next !== value ? next : null;
}

function removeMethodQualifiers(value: string): string | null {
  const next = value.replace(METHOD_QUALIFIER_RE, " ").replace(/\s+/g, " ").trim();
  return next && next !== value ? next : null;
}

function unifyHaemSpelling(value: string): string | null {
  const next = value.replace(/haemat/g, "hemat").replace(/haemo/g, "hemo");
  return next !== value ? next : null;
}

function flattenPunctuation(value: string): string | null {
  const next = value
    .replace(/[/,;:()\-–—&]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return next && next !== value ? next : null;
}

function reverseTwoWords(value: string): string | null {
  const parts = value.split(" ").filter(Boolean);
  if (parts.length !== 2) return null;
  const next = `${parts[1]} ${parts[0]}`;
  return next !== value ? next : null;
}

const TRANSFORMS: ReadonlyArray<(value: string) => string | null> = [
  stripTrailingParenthetical,
  removeMethodQualifiers,
  flattenPunctuation,
  unifyHaemSpelling,
  reverseTwoWords,
];

/**
 * Bounded closure of the normalized name under the transforms, in
 * deterministic breadth-first order. The first derivative of the base form
 * that matches the table wins, so the plainest reading of a printed name is
 * always tried first.
 */
export function mappingCandidates(printedName: string): string[] {
  const base = cleanPrintedName(printedName);
  if (!base) return [];
  const candidates = [base];
  const queue = [base];
  while (queue.length > 0 && candidates.length < 24) {
    const current = queue.shift() as string;
    for (const transform of TRANSFORMS) {
      const next = transform(current);
      if (next !== null && !candidates.includes(next)) {
        candidates.push(next);
        queue.push(next);
      }
    }
  }
  return candidates;
}

const GLUCOSE_NAME_RE = /\b(glucose|sugar)\b/;
const BARE_GLUCOSE_RE = /^(blood\s+)?(glucose|sugar)$/;
const URINE_SECTION_RE = /\b(urine|urinary|urinalysis)\b/;
const FASTING_RE = /\b(fasting|fbs|empty stomach)\b/;
const POST_MEAL_RE =
  /\b(post prandial|postprandial|post meal|post-meal|after meal|ppbs|two hours?|2 hours?|2 hrs?|2 h)\b/;
const RANDOM_RE = /\b(random|rbs|grbs|bsl)\b/;
const ABSOLUTE_WORD_RE = /\b(absolute|abs)\b/;
const QUALITATIVE_UNIT_RE = /^(\d*\+{1,4}|positive|negative|present|absent|nil|trace)$/i;

function unitIsQualitative(unit: string | undefined): boolean {
  if (!unit) return false;
  return QUALITATIVE_UNIT_RE.test(unit.trim());
}

function unitSignalsAbsoluteCount(unit: string | undefined): boolean {
  if (!unit) return false;
  // 10^3/uL, 10*3/uL, x10^3/uL, /cu.mm, /cumm - the printings Indian labs use.
  return /10\s*[\^*]?\s*3|\/cu\.?mm|x\s*10/i.test(unit);
}

type ContextHit = { localCode: string; rule: string; detail: string };

/** Rule 0: signals strong enough to beat the exact lookup. */
function contextOverride(base: string, context: MappingContext): ContextHit | null {
  const section = cleanPrintedName(context.sectionContext ?? "");

  // The bare differential names are the percent rows' aliases, so an
  // absolute-count word or unit has to decide the row before the exact lookup.
  if (
    /\bneutrophils?\b/.test(base) &&
    (ABSOLUTE_WORD_RE.test(base) || unitSignalsAbsoluteCount(context.unit))
  ) {
    return {
      localCode: "MC-ANC",
      rule: "absolute-neutrophil-count",
      detail: "an absolute-count word or unit on a neutrophil name",
    };
  }
  if (
    (/\blymphocytes?\b/.test(base) || /\blymph\b/.test(base)) &&
    (ABSOLUTE_WORD_RE.test(base) || unitSignalsAbsoluteCount(context.unit))
  ) {
    return {
      localCode: "MC-ALC",
      rule: "absolute-lymphocyte-count",
      detail: "an absolute-count word or unit on a lymphocyte name",
    };
  }

  if (unitIsQualitative(context.unit) && /\bproteins?\b/.test(base)) {
    return {
      localCode: "MC-UPROT",
      rule: "urine-protein",
      detail: "a dipstick-style unit, so the row is a urine protein",
    };
  }

  if (!GLUCOSE_NAME_RE.test(base)) return null;
  if (unitIsQualitative(context.unit)) {
    return {
      localCode: "MC-UGLU",
      rule: "urine-glucose",
      detail: "a dipstick-style unit, so the row is a urine glucose",
    };
  }
  if (URINE_SECTION_RE.test(section) && !/\bblood\b/.test(base)) {
    return {
      localCode: "MC-UGLU",
      rule: "urine-glucose",
      detail: "a urine section header over a bare glucose name",
    };
  }
  if (BARE_GLUCOSE_RE.test(base)) {
    if (FASTING_RE.test(section)) {
      return {
        localCode: "MC-GLU-F",
        rule: "fasting-glucose",
        detail: "a fasting section header over a bare glucose name",
      };
    }
    if (POST_MEAL_RE.test(section)) {
      return {
        localCode: "MC-GLU-PP",
        rule: "post-meal-glucose",
        detail: "a post-meal section header over a bare glucose name",
      };
    }
    if (RANDOM_RE.test(section)) {
      return {
        localCode: "MC-GLU-R",
        rule: "random-glucose",
        detail: "a random section header over a bare glucose name",
      };
    }
  }
  return null;
}

/** Rule 2: qualifiers carried by the printed name itself. */
function contextRule(base: string, context: MappingContext): ContextHit | null {
  const text = `${cleanPrintedName(context.sectionContext ?? "")} ${base}`;
  if (GLUCOSE_NAME_RE.test(base)) {
    if (FASTING_RE.test(text)) {
      return {
        localCode: "MC-GLU-F",
        rule: "fasting-glucose",
        detail: "a fasting qualifier on a glucose-family name",
      };
    }
    if (POST_MEAL_RE.test(text)) {
      return {
        localCode: "MC-GLU-PP",
        rule: "post-meal-glucose",
        detail: "a post-meal qualifier on a glucose-family name",
      };
    }
    if (RANDOM_RE.test(text)) {
      return {
        localCode: "MC-GLU-R",
        rule: "random-glucose",
        detail: "a random qualifier on a glucose-family name",
      };
    }
  }
  if (/\bt4\b/.test(base) && /\bfree\b/.test(base)) {
    return { localCode: "MC-FT4", rule: "free-t4", detail: "a free qualifier on a T4 name" };
  }
  if (/\bt3\b/.test(base) && /\bfree\b/.test(base)) {
    return { localCode: "MC-FT3", rule: "free-t3", detail: "a free qualifier on a T3 name" };
  }
  return null;
}

function mapped(
  printedName: string,
  normalizedName: string,
  analyte: Analyte,
  method: MappingMethod,
  confidence: number,
  matchedCandidate: string | undefined,
  detail: string,
): AnalyteMapping {
  return {
    printedName,
    normalizedName,
    matchedCandidate,
    method,
    confidence,
    analyte,
    loinc: analyte.loinc ?? undefined,
    loincLongName: analyte.loincLongName ?? undefined,
    localCode: analyte.localCode,
    provenance: `${detail}; curated table ${MAPPER_VERSION} row ${analyte.localCode}${
      analyte.loinc ? ` (LOINC ${analyte.loinc})` : " (no standard code in the table)"
    }`,
  };
}

/**
 * Local code for a name the table does not carry. Derived from the normalized
 * name, so the same printout always yields the same code, and never LOINC-shaped.
 */
export function unmappedAnalyteCode(printedName: string): string {
  const normalized = cleanPrintedName(printedName);
  return `${UNMAPPED_CODE_PREFIX}${fnv1a32(normalized || "analyte")}`;
}

/**
 * Map a printed name. Deterministic, synchronous, and free of model input:
 * the worst case is an explicit MC-UNMAPPED code with no standard code claimed.
 */
export function mapPrintedName(printedName: string, context: MappingContext = {}): AnalyteMapping {
  const base = cleanPrintedName(printedName);

  if (base) {
    // 0. Context overrides (dipstick units, section-timed glucose, absolute
    //    differentials).
    const override = contextOverride(base, context);
    if (override) {
      const analyte = getAnalyteByLocalCode(override.localCode);
      if (analyte) {
        return mapped(
          printedName,
          base,
          analyte,
          "context",
          0.9,
          undefined,
          `${override.rule}: ${override.detail}`,
        );
      }
    }

    // 1. Exact alias.
    const exact = findAnalyteByName(base);
    if (exact) {
      return mapped(
        printedName,
        base,
        exact,
        "exact_alias",
        1,
        base,
        `exact alias match "${base}" in the curated table`,
      );
    }

    // 2. Name-borne context rules.
    const rule = contextRule(base, context);
    if (rule) {
      const analyte = getAnalyteByLocalCode(rule.localCode);
      if (analyte) {
        return mapped(
          printedName,
          base,
          analyte,
          "context",
          0.9,
          undefined,
          `${rule.rule}: ${rule.detail}`,
        );
      }
    }

    // 3. Bounded transforms, each looked up exactly.
    for (const candidate of mappingCandidates(printedName)) {
      if (candidate === base) continue;
      const found = findAnalyteByName(candidate);
      if (found) {
        return mapped(
          printedName,
          base,
          found,
          "exact_alias",
          1,
          candidate,
          `exact alias match "${candidate}" after normalizing "${base}"`,
        );
      }
    }
  }

  // 4. Unmapped.
  return {
    printedName,
    normalizedName: base,
    method: "none",
    confidence: 0,
    localCode: unmappedAnalyteCode(printedName),
    provenance: base
      ? `No curated alias and no context rule for "${printedName}"; MediClarity local code assigned and no standard code claimed.`
      : "The printed name is empty after normalization; MediClarity local code assigned and no standard code claimed.",
  };
}
