// Critical-value classification.
//
// Playbook §1 N11 + T4.6: a value outside a critical limit, and every red-flag
// symptom, must produce conservative "contact your doctor / emergency services
// (112 in India)" copy, never reassurance.
//
// This module answers one question: "is this stored value outside a critical
// limit?" It is not clinical risk scoring. Thresholds are deliberately
// conservative (panic values, rounded outward), and a value that crosses none is
// reported as "ordinary" even when it is abnormal — the ordinary flagging UI
// still shows the out-of-range information.
//
// Why the units are load-bearing: values arrive here AFTER normalization
// (src/lib/labs.ts), which converts many analytes to a canonical unit — glucose
// is stored in mmol/L, creatinine in µmol/L, haemoglobin stays g/dL only if the
// lab printed it that way. A threshold written in mg/dL compared against a
// stored mmol/L value is not conservative, it is simply wrong: it fires on
// normal values and stays silent on real ones. So every threshold names the unit
// it is written in and the factors that bring a stored value into that unit.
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
// Sources (widely accepted clinical panic values, rounded conservatively):
//   - CLSI / professional practice exceptions for haematology and chemistry;
//     haemoglobin < 7 g/dL or > 20 g/dL and platelets < 20 x 10^3/µL are
//     universally treated as critical in tertiary guidelines.
//   - Potassium < 2.5 or > 6.5 mmol/L (standard electrolyte panic range).
//   - Sodium < 120 or > 160 mmol/L.
//   - Glucose < 40 or > 600 mg/dL (2.2 or 33.3 mmol/L).
//   - INR > 5.0 on warfarin.
//   - Creatinine > 10 mg/dL (> 884 µmol/L).
//   - SpO2 / O2 saturation are NEVER on this list: the printed value is not
//     reliable enough to escalate on.
//
// No LOINC code is required here; the module keys on a tightly restricted
// analyte matcher and refuses everything else.
import { EMERGENCY_NUMBER_INDIA } from "./emergency-number.ts";

export type CriticalLevel =
  "critical-low" | "critical-high" | "unit-unreadable" | "specimen-advisory" | "none";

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
}

/** One analyte's escalation rule. */
interface Threshold {
  /** Canonical unit the bounds are written in; "dimensionless" for ratios. */
  canonicalUnit: string;
  low?: number;
  high?: number;
  /** Whether the analyte has no unit at all (INR). */
  unitOptional?: boolean;
  /** Stored unit (after key normalization) -> factor into the canonical unit. */
  scales: Array<{ unit: RegExp; factor: number }>;
  /** Whether an analyte name refers to this rule. */
  matches: (canonicalName: string) => boolean;
  directive: (level: "low" | "high") => string;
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

function hasWord(name: string, word: string): boolean {
  return new RegExp(`(^|[^a-z0-9])${word}([^a-z0-9]|$)`).test(name);
}

const LIMIT_COPY = (analyte: string, level: "low" | "high" | null) =>
  `Your ${analyte} result is outside a critical limit${level ? ` (dangerously ${level})` : ""}. Contact your doctor promptly; if you feel unwell, call ${EMERGENCY_NUMBER_INDIA} or your local emergency number. This is health information, not medical advice.`;

const UNREADABLE_UNIT_COPY = `This row is for a value we check, but the unit on the report could not be read, so it could not be checked against a critical limit. Ask your doctor or the lab to confirm the unit on this row; if you feel unwell, call ${EMERGENCY_NUMBER_INDIA} or your local emergency number. This is health information, not medical advice.`;

const SPECIMEN_COPY = `This row is from a specimen that is not blood, so it is not compared against blood critical limits — but the value is outside the range that would need prompt attention in blood. Ask your doctor to interpret this row; if you feel unwell, call ${EMERGENCY_NUMBER_INDIA} or your local emergency number. This is health information, not medical advice.`;

const THRESHOLDS: Record<string, Threshold> = {
  hemoglobin: {
    canonicalUnit: "g/dL",
    low: 7,
    high: 20,
    scales: [
      { unit: /^g(m)?\/dl$/, factor: 1 },
      { unit: /^g(m)?%$/, factor: 1 },
      { unit: /^g(m)?\/100ml$/, factor: 1 },
      { unit: /^g(m)?\/l$/, factor: 0.1 },
    ],
    // HbA1c shares the word "hemoglobin" but is a different analyte; the
    // electrophoreses, free and fetal variants are not a total haemoglobin.
    matches: (name) =>
      !name.includes("a1c") &&
      !name.includes("glycated") &&
      !name.includes("glycosylated") &&
      !/electrophoresis|fraction|\bfree\b|\bfetal\b|\bfoetal\b|retic/.test(name) &&
      (hasWord(name, "hemoglobin") ||
        hasWord(name, "haemoglobin") ||
        hasWord(name, "hb") ||
        hasWord(name, "hgb")),
    directive: (level) => LIMIT_COPY("haemoglobin", level),
  },
  potassium: {
    canonicalUnit: "mmol/L",
    low: 2.5,
    // 6.0 rather than 6.5: the common lists call >6.0 critical, and the wider
    // bound costs a few extra flags rather than missing a dangerous value.
    high: 6.0,
    scales: [
      { unit: /^mmol\/l$/, factor: 1 },
      { unit: /^meq\/l$/, factor: 1 },
    ],
    matches: (name) =>
      hasWord(name, "potassium") ||
      // "K+" is the common printout; a bare "K" is potassium too, but "vitamin
      // K" and other K-named tests are not.
      /\bk\s*\+/.test(name) ||
      /\b(s|serum|plasma|blood)[.\s-]*k\b/.test(name) ||
      name === "k",
    directive: (level) => LIMIT_COPY("potassium", level),
  },
  sodium: {
    canonicalUnit: "mmol/L",
    low: 120,
    high: 160,
    scales: [
      { unit: /^mmol\/l$/, factor: 1 },
      { unit: /^meq\/l$/, factor: 1 },
    ],
    matches: (name) =>
      hasWord(name, "sodium") ||
      /\bna\s*\+/.test(name) ||
      /\b(s|serum|plasma|blood)[.\s-]*na\b/.test(name),
    directive: (level) => LIMIT_COPY("sodium", level),
  },
  glucose: {
    canonicalUnit: "mg/dL",
    low: 40,
    // 500 rather than 600: DKA/HHS range values start around 500 mg/dL and are
    // exactly the values a patient must not be left to read as "just high".
    high: 500,
    scales: [
      { unit: /^mg\/dl$/, factor: 1 },
      { unit: /^mg%$/, factor: 1 },
      { unit: /^mg\/100ml$/, factor: 1 },
      { unit: /^g(m)?\/l$/, factor: 100 },
      { unit: /^mmol\/l$/, factor: 18.0182 },
    ],
    // Indian printouts name glucose by collection, not by the word "glucose":
    // RBS / GRBS / PPBS / FBS and "Blood Sugar Random" are all blood glucose.
    // "Glucose 6 phosphate dehydrogenase" is an enzyme that borrows the word.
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
    directive: (level) => LIMIT_COPY("blood glucose", level),
  },
  platelets: {
    // Thresholds are written in thousands per microlitre, which is the unit
    // most Indian printouts use ("10^3/uL", "K/uL").
    canonicalUnit: "10^3/uL",
    low: 20,
    // Extreme thrombocytosis is on several critical-value lists, and a count
    // that high is rare enough that escalating it costs almost nothing.
    high: 1000,
    scales: [
      // unitKey maps µ/μ -> u and ³ -> ^3 before these patterns run.
      { unit: /^(10\^3|x10\^3|k|thou|thousand)\/(ul|microliter|mcl)$/, factor: 1 },
      { unit: /^10\^9\/l$/, factor: 1 },
      { unit: /^x10\^9\/l$/, factor: 1 },
      { unit: /^10\^6\/(ul|microliter|mcl)$/, factor: 1000 },
      { unit: /^(mill\/cumm|million\/(ul|microliter)|million\/cumm|10\^6\/cumm)$/, factor: 1000 },
      { unit: /^(cells|cell)\/(cumm|cu\.?mm|mm3)$/, factor: 0.001 },
      { unit: /^(lakh|lakhs|lac|lacs)\/(cmm|cumm)$/, factor: 100 },
      { unit: /^\/(ul|cmm|cu\.?mm|mm3|microliter)$/, factor: 0.001 },
    ],
    // Platelet *indices* (distribution width, mean volume, immature fraction)
    // carry "platelet" in their names but are not platelet counts.
    matches: (name) =>
      !/distribution|width|pdw|\bmpv\b|volume|immature|fraction/.test(name) &&
      (hasWord(name, "platelets") || hasWord(name, "platelet") || hasWord(name, "plt")),
    directive: (level) => LIMIT_COPY("platelet count", level),
  },
  inr: {
    canonicalUnit: "dimensionless",
    high: 5,
    unitOptional: true,
    scales: [],
    matches: (name) =>
      hasWord(name, "inr") ||
      name.includes("international normalis") ||
      name.includes("international normaliz"),
    directive: (level) => LIMIT_COPY("INR", level),
  },
  creatinine: {
    canonicalUnit: "mg/dL",
    high: 10,
    scales: [
      { unit: /^mg\/dl$/, factor: 1 },
      { unit: /^mg%$/, factor: 1 },
      { unit: /^(u|micro)mol\/l$/, factor: 1 / 88.4 },
    ],
    matches: (name) =>
      (hasWord(name, "creatinine") || hasWord(name, "creat")) &&
      !name.includes("clearance") &&
      // Ratios such as the albumin/creatinine ratio are not a creatinine
      // level, and creatinine kinase is an enzyme, not a creatinine.
      !name.includes("ratio") &&
      !/kinase|phosphokinase/.test(name),
    directive: () => LIMIT_COPY("creatinine", null),
  },
};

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

function thresholdFor(canonicalName: string): Threshold | null {
  for (const threshold of Object.values(THRESHOLDS)) {
    if (threshold.matches(canonicalName)) return threshold;
  }
  return null;
}

export function criticalValueDecision(
  analyte: string | null | undefined,
  value: number,
  unit: string | null | undefined,
): CriticalDecision {
  const none: CriticalDecision = { level: "none", critical: false, directive: null };
  if (!Number.isFinite(value)) return none;

  const name = canonicalOf(analyte ?? "");
  const threshold = thresholdFor(name);
  if (!threshold) return none;

  const key = unitKey(unit);
  // INR is a ratio: a blank unit and an explicit "ratio"/"index" are the same
  // thing, and Indian printouts routinely put "Ratio" in the unit column.
  const dimensionless =
    threshold.unitOptional && (key === "" || /^(ratio|index|unitless|dimensionless)$/.test(key));
  const scale = dimensionless
    ? { factor: 1 }
    : threshold.scales.find((entry) => entry.unit.test(key));

  if (!scale) {
    // A unit we cannot interpret is not a reason to stay silent about a value we
    // otherwise escalate, and it is not a reason to claim it is critical either.
    return { level: "unit-unreadable", critical: false, directive: UNREADABLE_UNIT_COPY };
  }

  const normalizedValue = value * scale.factor;
  // Compare with a relative tolerance: a value that round-trips through the
  // normalizer's unit conversion (600 mg/dL -> mmol/L -> mg/dL) comes back a few
  // ulps off, and a bound the lab printed exactly must not drift across the line.
  const crossesLow =
    threshold.low !== undefined && normalizedValue < threshold.low - Math.abs(threshold.low) * 1e-6;
  const crossesHigh =
    threshold.high !== undefined &&
    normalizedValue > threshold.high + Math.abs(threshold.high) * 1e-6;

  if (!isBloodComparable(name)) {
    // A blood panic threshold does not apply to this specimen. For fluids whose
    // analyte values parallel blood (CSF, pleural, synovial) a value outside
    // the blood limit still deserves a clinician's eye rather than silence;
    // for excreted specimens (urine, 24h collections, stool) there is no
    // comparable scale at all and the row is left alone.
    if (FLUID_SPECIMEN.test(name) && (crossesLow || crossesHigh)) {
      return {
        level: "specimen-advisory",
        critical: false,
        directive: SPECIMEN_COPY,
        normalizedValue,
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
    };
  }
  if (crossesHigh) {
    return {
      level: "critical-high",
      critical: true,
      directive: threshold.directive("high"),
      normalizedValue,
    };
  }
  return { ...none, normalizedValue };
}

// Guardrails against future drift: the set of rules must not shrink silently.
export function isCriticalThresholdSet(): boolean {
  return Object.keys(THRESHOLDS).length >= 7;
}
