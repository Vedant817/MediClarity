// Critical-value classification.
//
// Playbook §1 N11 + T4.6: a value outside a critical limit, and every red-flag
// symptom, must produce conservative "contact your doctor / emergency services
// (112 in India)" copy, never reassurance.
//
// This module answers one question: "is this stored value outside a critical
// limit?" It is not clinical risk scoring. A value that crosses no limit is
// reported as "ordinary" even when it is abnormal — the ordinary flagging UI
// still shows the out-of-range information.
//
// The thresholds are the curated table's (src/data/analytes.v1.json, T4.1/T4.2):
// every bound there is the conservative end of cited critical-value lists, and
// this module consumes it through the same fail-closed mapper the rest of the
// pipeline uses. A rule may carry a fallback bound for an analyte the table does
// not bound yet (creatinine today); the table's bound always wins where it
// exists, and the most conservative of the two is used when both do.
//
// Why the units are load-bearing: values arrive here AFTER normalization
// (src/lib/labs.ts), which converts many analytes to a canonical unit — glucose
// is stored in mmol/L, creatinine in µmol/L, haemoglobin stays g/dL only if the
// lab printed it that way. A threshold written in mg/dL compared against a
// stored mmol/L value is not conservative, it is simply wrong: it fires on
// normal values and stays silent on real ones. So every rule names the unit its
// bounds are written in and the factors that bring a stored value into that unit.
//
// Failure modes, deliberately:
//   - unknown analyte            -> no escalation (we have no threshold to apply)
//   - known analyte, unreadable
//     or missing unit            -> a non-critical "ask a clinician to check
//                                   this row" advisory, never silence
//   - excreted specimen
//     (urine, 24h collection)    -> no escalation: a blood threshold does not
//                                   apply to it
//   - fluid specimen whose value
//     would be critical in blood
//     (CSF, pleural, synovial)   -> a non-critical "ask your doctor to
//                                   interpret this row" advisory
//
// SpO2 / O2 saturation are NEVER on this list: the printed value is not
// reliable enough to escalate on.
import { EMERGENCY_NUMBER_INDIA } from "./emergency-number.ts";
import { analytesWithCriticalBounds, getAnalyteByLocalCode } from "./analyte-table.ts";
import { mapPrintedName } from "./analyte-mapper.ts";

// CriticalLevel lives in ./critical-level.ts (leaf, client-safe);
// re-exported here so existing importers keep working.
import type { CriticalLevel } from "./critical-level.ts";
export type { CriticalLevel } from "./critical-level.ts";

/**
 * Coerce a stored value to a finite number, or `null`.
 *
 * `Number(null)` is 0 and `Number("")` is 0, so the naive coercion turns a
 * missing value into 0 — which is a critical value for several analytes. Every
 * caller that reads a value off a document must come through here.
 *
 * A string that carries its unit ("7.1 mmol/L") yields its leading number: the
 * unit still has to come from the unit field, so an embedded unit can never
 * smuggle a scale factor past the classifier.
 */
export function toFiniteNumber(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return null;
    const parsed = Number(trimmed);
    if (Number.isFinite(parsed)) return parsed;
    const leading = /^-?\d+(?:\.\d+)?/.exec(trimmed);
    if (!leading) return null;
    const fromLeading = Number(leading[0]);
    return Number.isFinite(fromLeading) ? fromLeading : null;
  }
  return null;
}

export interface CriticalDecision {
  level: CriticalLevel;
  /** True only when a critical limit was crossed. */
  critical: boolean;
  /**
   * Copy that must be shown wherever this value is shown. Present for critical
   * values AND for values whose unit could not be read (the advisory asks a
   * clinician to check the row). Null only when there is nothing to say.
   */
  directive: string | null;
  /** The value expressed in the threshold's unit, for tests and diagnostics. */
  normalizedValue?: number;
  /** The curated row the printed name resolved to, when one did. */
  localCode?: string;
  /** Where the applied bound came from: the curated table or a rule fallback. */
  boundSource?: "table" | "fallback";
}

/** One analyte's escalation rule. */
interface Threshold {
  /** Canonical unit the bounds are written in; "dimensionless" for ratios. */
  canonicalUnit: string;
  /** Curated rows this rule owns; their cited bounds take precedence. */
  localCodes: readonly string[];
  /**
   * Bound used only when no owned row carries one. Kept for analytes whose
   * critical bound still awaits a cited source (creatinine today).
   */
  fallbackLow?: number;
  fallbackHigh?: number;
  /** Whether the analyte has no unit at all (INR). */
  unitOptional?: boolean;
  /** Stored unit (after key normalization) -> factor into the canonical unit. */
  scales: ReadonlyArray<{ unit: RegExp; factor: number }>;
  /**
   * Last-resort matcher for printed names the curated mapper cannot resolve
   * (an unusual long form, a specimen-prefixed name). The table stays first:
   * this runs only when the mapper returned no row at all.
   */
  matches?: (canonicalName: string) => boolean;
  directive: (level: "low" | "high") => string;
}

function hasWord(name: string, word: string): boolean {
  return new RegExp(`(^|[^a-z0-9])${word}([^a-z0-9]|$)`).test(name);
}

function unitKey(unit: string | null | undefined): string {
  return (unit ?? "")
    .trim()
    .toLowerCase()
    .replace(/[μµ]/g, "u")
    .replace(/³/g, "^3")
    .replace(/[()]/g, "")
    .replace(/\s+/g, "");
}

/**
 * Specimens that are not blood and whose values do not parallel blood at all
 * (excreted or collection specimens): a blood panic threshold is meaningless.
 */
const EXCRETED_SPECIMEN =
  /\b(urine|urinary|24\s*[- ]?\s*(h|hr|hrs|hour|hours)|stool|swab|faeces|feces)\b/;

/**
 * Specimens that are not blood but whose analyte values do parallel blood
 * (CSF and serous fluids): the blood threshold must not be applied directly,
 * but a value outside it deserves a clinician's eye rather than silence.
 */
const FLUID_SPECIMEN = /\b(fluid|csf|pleural|ascitic|synovial|pericardial)\b/;

function isBloodComparable(name: string): boolean {
  return !EXCRETED_SPECIMEN.test(name) && !FLUID_SPECIMEN.test(name);
}

const LIMIT_COPY = (analyte: string, level: "low" | "high" | null) =>
  `Your ${analyte} result is outside a critical limit${level ? ` (dangerously ${level})` : ""}. Contact your doctor promptly; if you feel unwell, call ${EMERGENCY_NUMBER_INDIA} or your local emergency number. This is health information, not medical advice.`;

const UNREADABLE_UNIT_COPY = `This row is for a value we check, but the unit on the report could not be read, so it could not be checked against a critical limit. Ask your doctor or the lab to confirm the unit on this row; if you feel unwell, call ${EMERGENCY_NUMBER_INDIA} or your local emergency number. This is health information, not medical advice.`;

const SPECIMEN_COPY = `This row is from a specimen that is not blood, so it is not compared against blood critical limits — but the value is outside the range that would need prompt attention in blood. Ask your doctor to interpret this row; if you feel unwell, call ${EMERGENCY_NUMBER_INDIA} or your local emergency number. This is health information, not medical advice.`;

const MARKED_COPY = (analyte: string) =>
  `The lab marked your ${analyte} result as critical or panic. Contact your doctor promptly; if you feel unwell, call ${EMERGENCY_NUMBER_INDIA} or your local emergency number. This is health information, not medical advice.`;

/** A printed name is untrusted document text; it may appear in copy, bounded. */
function safeAnalyteLabel(analyte: string | null | undefined): string {
  const cleaned = (analyte ?? "")
    .replace(/[<>`*_#|]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
  return cleaned || "lab";
}

/** Units Indian printouts use for cell counts, all expressed in 10^3/µL. */
const COUNT_SCALES: ReadonlyArray<{ unit: RegExp; factor: number }> = [
  // unitKey maps µ/μ -> u and ³ -> ^3 before these patterns run.
  { unit: /^(10\^3|x10\^3|k|thou|thousand)\/(ul|microliter|mcl)$/, factor: 1 },
  { unit: /^10\^9\/l$/, factor: 1 },
  { unit: /^x10\^9\/l$/, factor: 1 },
  { unit: /^10\^6\/(ul|microliter|mcl)$/, factor: 1000 },
  { unit: /^(mill\/cumm|million\/(ul|microliter)|million\/cumm|10\^6\/cumm)$/, factor: 1000 },
  { unit: /^(cells|cell)\/(cumm|cu\.?mm|mm3)$/, factor: 0.001 },
  { unit: /^(lakh|lakhs|lac|lacs)\/(cmm|cumm)$/, factor: 100 },
  { unit: /^\/(ul|cmm|cu\.?mm|mm3|microliter)$/, factor: 0.001 },
];

/**
 * The rules. Order does not matter: a printed name resolves through the curated
 * mapper first, and the rule that owns the mapped row is used.
 *
 * A rule's canonical unit must equal the critical unit of every owned row that
 * carries a bound; `criticalThresholdAudit()` reports violations and a test
 * asserts there are none.
 */
const THRESHOLDS: readonly Threshold[] = [
  {
    canonicalUnit: "g/dL",
    localCodes: ["MC-HB"],
    matches: (name) =>
      !name.includes("a1c") &&
      !name.includes("glycated") &&
      !name.includes("glycosylated") &&
      !/electrophoresis|fraction|\bfree\b|\bfetal\b|\bfoetal\b|retic/.test(name) &&
      (hasWord(name, "hemoglobin") ||
        hasWord(name, "haemoglobin") ||
        hasWord(name, "hb") ||
        hasWord(name, "hgb")),
    fallbackLow: 7,
    fallbackHigh: 20,
    scales: [
      { unit: /^g(m)?\/dl$/, factor: 1 },
      { unit: /^g(m)?%$/, factor: 1 },
      { unit: /^g(m)?\/100ml$/, factor: 1 },
      { unit: /^g(m)?\/l$/, factor: 0.1 },
    ],
    directive: (level) => LIMIT_COPY("haemoglobin", level),
  },
  {
    canonicalUnit: "mmol/L",
    localCodes: ["MC-K"],
    matches: (name) =>
      hasWord(name, "potassium") ||
      /\bk\s*\+/.test(name) ||
      /\b(s|serum|plasma|blood)[.\s-]*k\b/.test(name) ||
      name === "k",
    fallbackLow: 2.5,
    // 6.0 rather than 6.5: the common lists call >6.0 critical, and the wider
    // bound costs a few extra flags rather than missing a dangerous value.
    fallbackHigh: 6.0,
    scales: [
      { unit: /^mmol\/l$/, factor: 1 },
      { unit: /^meq\/l$/, factor: 1 },
    ],
    directive: (level) => LIMIT_COPY("potassium", level),
  },
  {
    canonicalUnit: "mmol/L",
    localCodes: ["MC-NA"],
    matches: (name) =>
      hasWord(name, "sodium") ||
      /\bna\s*\+/.test(name) ||
      /\b(s|serum|plasma|blood)[.\s-]*na\b/.test(name),
    fallbackLow: 120,
    fallbackHigh: 160,
    scales: [
      { unit: /^mmol\/l$/, factor: 1 },
      { unit: /^meq\/l$/, factor: 1 },
    ],
    directive: (level) => LIMIT_COPY("sodium", level),
  },
  {
    canonicalUnit: "mg/dL",
    localCodes: ["MC-GLU-F", "MC-GLU-PP", "MC-GLU-R"],
    matches: (name) =>
      !name.includes("dehydrogenase") &&
      !name.includes("phosphate") &&
      (hasWord(name, "glucose") ||
        hasWord(name, "fbs") ||
        hasWord(name, "rbs") ||
        hasWord(name, "grbs") ||
        hasWord(name, "ppbs") ||
        hasWord(name, "bsl") ||
        name.includes("blood sugar")),
    fallbackLow: 40,
    // 500 rather than 600: DKA/HHS range values start around 500 mg/dL and are
    // exactly the values a patient must not be left to read as "just high".
    fallbackHigh: 500,
    scales: [
      { unit: /^mg\/dl$/, factor: 1 },
      { unit: /^mg%$/, factor: 1 },
      { unit: /^mg\/100ml$/, factor: 1 },
      { unit: /^g(m)?\/l$/, factor: 100 },
      { unit: /^mmol\/l$/, factor: 18.0182 },
    ],
    directive: (level) => LIMIT_COPY("blood glucose", level),
  },
  {
    // Thresholds are written in thousands per microlitre, which is the unit
    // most Indian printouts use ("10^3/uL", "K/uL").
    canonicalUnit: "10^3/uL",
    localCodes: ["MC-PLT"],
    matches: (name) =>
      !/distribution|width|pdw|\bmpv\b|volume|immature|fraction/.test(name) &&
      (hasWord(name, "platelets") || hasWord(name, "platelet") || hasWord(name, "plt")),
    fallbackLow: 20,
    // Extreme thrombocytosis is on several critical-value lists, and a count
    // that high is rare enough that escalating it costs almost nothing.
    fallbackHigh: 1000,
    scales: COUNT_SCALES,
    directive: (level) => LIMIT_COPY("platelet count", level),
  },
  {
    canonicalUnit: "10^3/uL",
    localCodes: ["MC-WBC"],
    matches: (name) =>
      hasWord(name, "wbc") ||
      hasWord(name, "tlc") ||
      hasWord(name, "leucocytes") ||
      hasWord(name, "leukocytes") ||
      name.includes("white blood") ||
      name.includes("total leucocyte") ||
      name.includes("total leukocyte"),
    scales: COUNT_SCALES,
    directive: (level) => LIMIT_COPY("white blood cell count", level),
  },
  {
    canonicalUnit: "10^3/uL",
    localCodes: ["MC-ANC"],
    matches: (name) => hasWord(name, "anc") || name.includes("absolute neutrophil"),
    scales: COUNT_SCALES,
    directive: (level) => LIMIT_COPY("absolute neutrophil count", level),
  },
  {
    canonicalUnit: "ratio",
    localCodes: ["MC-INR"],
    matches: (name) =>
      hasWord(name, "inr") ||
      name.includes("international normalis") ||
      name.includes("international normaliz"),
    fallbackHigh: 5,
    unitOptional: true,
    scales: [],
    directive: (level) => LIMIT_COPY("INR", level),
  },
  {
    canonicalUnit: "mg/dL",
    localCodes: ["MC-CREA"],
    matches: (name) =>
      (hasWord(name, "creatinine") || hasWord(name, "creat")) &&
      !name.includes("clearance") &&
      !name.includes("ratio") &&
      !/kinase|phosphokinase/.test(name),
    // The curated table has no cited adult critical bound for creatinine yet
    // (HA-007 records the sourcing gap); this fallback is the pre-table rule and
    // is documented in the ledger rather than silently retired.
    fallbackHigh: 10,
    scales: [
      { unit: /^mg\/dl$/, factor: 1 },
      { unit: /^mg%$/, factor: 1 },
      { unit: /^(u|micro)mol\/l$/, factor: 1 / 88.4 },
    ],
    directive: () => LIMIT_COPY("creatinine", null),
  },
  {
    canonicalUnit: "mmol/L",
    localCodes: ["MC-LACT"],
    matches: (name) => hasWord(name, "lactate"),
    scales: [
      { unit: /^mmol\/l$/, factor: 1 },
      { unit: /^meq\/l$/, factor: 1 },
    ],
    directive: (level) => LIMIT_COPY("lactate", level),
  },
  {
    canonicalUnit: "mg/dL",
    localCodes: ["MC-CA"],
    // Ionised calcium has its own (very different) bounds; total-calcium
    // thresholds must never be applied to it.
    matches: (name) => hasWord(name, "calcium") && !/ionis|ioniz|\bica\b/.test(name),
    scales: [
      { unit: /^mg\/dl$/, factor: 1 },
      { unit: /^mg%$/, factor: 1 },
      { unit: /^mmol\/l$/, factor: 4.008 },
    ],
    directive: (level) => LIMIT_COPY("calcium", level),
  },
  {
    canonicalUnit: "mmol/L",
    localCodes: ["MC-HCO3"],
    matches: (name) => hasWord(name, "bicarbonate"),
    scales: [
      { unit: /^mmol\/l$/, factor: 1 },
      { unit: /^meq\/l$/, factor: 1 },
    ],
    directive: (level) => LIMIT_COPY("bicarbonate", level),
  },
  {
    canonicalUnit: "%",
    localCodes: ["MC-HCT"],
    matches: (name) =>
      hasWord(name, "hematocrit") ||
      hasWord(name, "haematocrit") ||
      hasWord(name, "hct") ||
      hasWord(name, "pcv") ||
      name.includes("packed cell volume"),
    scales: [
      { unit: /^%$/, factor: 1 },
      { unit: /^l\/l$/, factor: 100 },
    ],
    directive: (level) => LIMIT_COPY("haematocrit", level),
  },
  {
    canonicalUnit: "mg/dL",
    localCodes: ["MC-MG"],
    matches: (name) => hasWord(name, "magnesium"),
    scales: [
      { unit: /^mg\/dl$/, factor: 1 },
      { unit: /^mg%$/, factor: 1 },
      { unit: /^mmol\/l$/, factor: 2.43 },
    ],
    directive: (level) => LIMIT_COPY("magnesium", level),
  },
  {
    canonicalUnit: "mg/dL",
    localCodes: ["MC-PHOS"],
    matches: (name) =>
      hasWord(name, "phosphorus") ||
      (hasWord(name, "phosphate") && !/alkaline|dehydrogenase|glucose|urine/.test(name)),

    scales: [
      { unit: /^mg\/dl$/, factor: 1 },
      { unit: /^mg%$/, factor: 1 },
      { unit: /^mmol\/l$/, factor: 3.097 },
    ],
    directive: (level) => LIMIT_COPY("phosphorus", level),
  },
  {
    canonicalUnit: "U/L",
    localCodes: ["MC-ALT"],
    matches: (name) =>
      hasWord(name, "alt") || hasWord(name, "sgpt") || name.includes("alanine aminotransferase"),
    scales: [
      { unit: /^u\/l$/, factor: 1 },
      { unit: /^iu\/l$/, factor: 1 },
      { unit: /^units?\/l$/, factor: 1 },
    ],
    directive: (level) => LIMIT_COPY("ALT", level),
  },
  {
    canonicalUnit: "U/L",
    localCodes: ["MC-AST"],
    matches: (name) =>
      hasWord(name, "ast") || hasWord(name, "sgot") || name.includes("aspartate aminotransferase"),
    scales: [
      { unit: /^u\/l$/, factor: 1 },
      { unit: /^iu\/l$/, factor: 1 },
      { unit: /^units?\/l$/, factor: 1 },
    ],
    directive: (level) => LIMIT_COPY("AST", level),
  },
  {
    canonicalUnit: "mg/dL",
    localCodes: ["MC-BUN"],
    // Plain "Urea" is a different measurement with different units; only the
    // explicitly named BUN may use these bounds.
    matches: (name) => hasWord(name, "bun") || name.includes("blood urea nitrogen"),
    scales: [
      { unit: /^mg\/dl$/, factor: 1 },
      { unit: /^mg%$/, factor: 1 },
      { unit: /^mmol\/l$/, factor: 2.8 },
    ],
    directive: (level) => LIMIT_COPY("blood urea nitrogen", level),
  },
];

const BY_LOCAL_CODE = new Map<string, Threshold>();
for (const threshold of THRESHOLDS) {
  for (const code of threshold.localCodes) BY_LOCAL_CODE.set(code, threshold);
}

export interface EffectiveBounds {
  low?: number;
  high?: number;
  source: "table" | "fallback" | "none";
}

/**
 * A rule's bounds: the most conservative of its fallback and every cited bound
 * on the rows it owns (highest low, lowest high). Table bounds are used only
 * when the row's critical unit matches the rule's canonical unit; a mismatch is
 * a programming error that `criticalThresholdAudit()` surfaces to the tests.
 */
export function boundsForRule(threshold: Threshold): EffectiveBounds {
  let low = threshold.fallbackLow;
  let high = threshold.fallbackHigh;
  let fromTable = false;
  for (const code of threshold.localCodes) {
    const row = getAnalyteByLocalCode(code);
    if (!row || (row.criticalLow === null && row.criticalHigh === null)) continue;
    if (unitKey(row.criticalUnit) !== unitKey(threshold.canonicalUnit)) continue;
    fromTable = true;
    if (row.criticalLow !== null)
      low = low === undefined ? row.criticalLow : Math.max(low, row.criticalLow);
    if (row.criticalHigh !== null)
      high = high === undefined ? row.criticalHigh : Math.min(high, row.criticalHigh);
  }
  if (fromTable) return { low, high, source: "table" };
  if (low !== undefined || high !== undefined) return { low, high, source: "fallback" };
  return { source: "none" };
}

const EFFECTIVE_BOUNDS = new Map<Threshold, EffectiveBounds>(
  THRESHOLDS.map((threshold) => [threshold, boundsForRule(threshold)]),
);

/** Test hook: rows whose critical unit disagrees with the rule that owns them. */
export function criticalThresholdAudit(): string[] {
  const problems: string[] = [];
  const owners = new Map<string, number>();
  for (const threshold of THRESHOLDS) {
    for (const code of threshold.localCodes) {
      owners.set(code, (owners.get(code) ?? 0) + 1);
      const row = getAnalyteByLocalCode(code);
      if (!row) {
        problems.push(`${code}: owned by a rule but missing from the table`);
        continue;
      }
      if (
        (row.criticalLow !== null || row.criticalHigh !== null) &&
        unitKey(row.criticalUnit) !== unitKey(threshold.canonicalUnit)
      ) {
        problems.push(
          `${code}: critical unit ${row.criticalUnit} is not the rule's ${threshold.canonicalUnit}`,
        );
      }
    }
  }
  for (const [code, count] of owners) {
    if (count > 1) problems.push(`${code}: owned by ${count} rules`);
  }
  return problems;
}

/** Test hook: every curated row that carries a bound must be owned by a rule. */
export function unownedBoundedAnalytes(): string[] {
  const owned = new Set(THRESHOLDS.flatMap((threshold) => threshold.localCodes));
  return analytesWithCriticalBounds()
    .filter((row) => !owned.has(row.localCode))
    .map((row) => row.localCode);
}

function canonicalOf(name: string): string {
  return (
    (name ?? "")
      .trim()
      .toLowerCase()
      // "C.S.F." and "U." are common printed abbreviations; the specimen guard
      // reads normalised names, so they have to be folded in first.
      .replace(/\bc\s*\.\s*s\s*\.\s*f\s*\.?/g, "csf")
      .replace(/\bu\.\s*(?=[a-z])/g, "urine ")
      .replace(/\s+/g, " ")
  );
}

export interface CriticalOptions {
  /**
   * The report itself marks this row critical / panic. A printed marker is a
   * fact about the document, so it can add escalation but never remove it.
   */
  labMarkedCritical?: boolean;
}

function markedDecision(analyte: string | null | undefined): CriticalDecision {
  return {
    level: "critical-marked",
    critical: true,
    directive: MARKED_COPY(safeAnalyteLabel(analyte)),
  };
}

export function criticalValueDecision(
  analyte: string | null | undefined,
  value: number,
  unit: string | null | undefined,
  options: CriticalOptions = {},
): CriticalDecision {
  const none: CriticalDecision = { level: "none", critical: false, directive: null };
  if (!Number.isFinite(value)) return none;
  const marked = options.labMarkedCritical === true;

  const name = canonicalOf(analyte ?? "");
  const mapping = mapPrintedName(name, { unit: unit ?? undefined });
  const threshold = mapping.analyte
    ? (BY_LOCAL_CODE.get(mapping.analyte.localCode) ?? null)
    : (THRESHOLDS.find((rule) => rule.matches?.(name)) ?? null);
  if (!threshold) return marked ? markedDecision(analyte) : none;

  const bounds = EFFECTIVE_BOUNDS.get(threshold) ?? { source: "none" as const };
  const localCode = mapping.analyte?.localCode;

  const key = unitKey(unit);
  // INR is a ratio: a blank unit and an explicit "ratio"/"index" are the same
  // thing, and Indian printouts routinely put "Ratio" in the unit column.
  const dimensionless =
    threshold.unitOptional && (key === "" || /^(ratio|index|unitless|dimensionless)$/.test(key));
  const scale = dimensionless
    ? { factor: 1 }
    : threshold.scales.find((entry) => entry.unit.test(key));

  if (!scale) {
    // A printed critical marker survives an unreadable unit: the lab already
    // said the row matters. Otherwise a unit we cannot interpret is not a
    // reason to stay silent about a value we otherwise escalate, and it is not
    // a reason to claim it is critical either.
    if (marked) return markedDecision(analyte);
    return {
      level: "unit-unreadable",
      critical: false,
      directive: UNREADABLE_UNIT_COPY,
      localCode,
    };
  }

  const normalizedValue = value * scale.factor;
  // Compare with a relative tolerance: a value that round-trips through the
  // normalizer's unit conversion (600 mg/dL -> mmol/L -> mg/dL) comes back a few
  // ulps off, and a bound the lab printed exactly must not drift across the line.
  const crossesLow =
    bounds.low !== undefined && normalizedValue < bounds.low - Math.abs(bounds.low) * 1e-6;
  const crossesHigh =
    bounds.high !== undefined && normalizedValue > bounds.high + Math.abs(bounds.high) * 1e-6;

  if (!isBloodComparable(name)) {
    // A blood panic threshold does not apply to this specimen. For fluids whose
    // analyte values parallel blood (CSF, pleural, synovial) a value outside
    // the blood limit still deserves a clinician's eye rather than silence;
    // for excreted specimens (urine, 24h collections, stool) there is no
    // comparable scale at all and the row is left alone. A printed marker
    // still stands on its own.
    if (marked) return markedDecision(analyte);
    if (FLUID_SPECIMEN.test(name) && (crossesLow || crossesHigh)) {
      return {
        level: "specimen-advisory",
        critical: false,
        directive: SPECIMEN_COPY,
        normalizedValue,
        localCode,
        boundSource: bounds.source === "none" ? undefined : bounds.source,
      };
    }
    return none;
  }

  if (crossesLow) {
    return {
      level: "critical-low",
      critical: true,
      directive: threshold.directive("low"),
      normalizedValue,
      localCode,
      boundSource: bounds.source === "none" ? undefined : bounds.source,
    };
  }
  if (crossesHigh) {
    return {
      level: "critical-high",
      critical: true,
      directive: threshold.directive("high"),
      normalizedValue,
      localCode,
      boundSource: bounds.source === "none" ? undefined : bounds.source,
    };
  }
  if (marked) return markedDecision(analyte);
  return {
    ...none,
    normalizedValue,
    localCode,
    boundSource: bounds.source === "none" ? undefined : bounds.source,
  };
}

// Guardrails against future drift: the rules must not shrink silently, and
// every rule must actually have a bound to apply.
export function isCriticalThresholdSet(): boolean {
  return (
    THRESHOLDS.length >= 7 &&
    THRESHOLDS.every((threshold) => {
      const bounds = EFFECTIVE_BOUNDS.get(threshold);
      return bounds !== undefined && (bounds.low !== undefined || bounds.high !== undefined);
    })
  );
}
