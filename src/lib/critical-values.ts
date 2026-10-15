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
//   - specimen we do not cover
//     (urine, 24h collection)    -> no escalation: a blood threshold does not
//                                   apply to it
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

export type CriticalLevel = "critical-low" | "critical-high" | "unit-unreadable" | "none";

/**
 * Coerce a stored value to a finite number, or `null`.
 *
 * `Number(null)` is 0 and `Number("")` is 0, so the naive coercion turns a
 * missing value into 0 — which is a critical value for several analytes. Every
 * caller that reads a value off a document must come through here.
 */
export function toFiniteNumber(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return null;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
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
  return (unit ?? "").trim().toLowerCase().replace(/μ/g, "µ").replace(/\s+/g, "");
}

/** Specimens where a blood panic threshold does not apply. */
const NON_BLOOD_SPECIMEN =
  /\b(urine|urinary|24\s?h|24\s?hour|fluid|csf|stool|swab|pleural|ascitic|synovial)\b/;

function isBloodComparable(name: string): boolean {
  return !NON_BLOOD_SPECIMEN.test(name);
}

function hasWord(name: string, word: string): boolean {
  return new RegExp(`(^|[^a-z0-9])${word}([^a-z0-9]|$)`).test(name);
}

const LIMIT_COPY = (analyte: string, level: "low" | "high" | null) =>
  `Your ${analyte} result is outside a critical limit${level ? ` (dangerously ${level})` : ""}. Contact your doctor promptly; if you feel unwell, call ${EMERGENCY_NUMBER_INDIA} or your local emergency number. This is health information, not medical advice.`;

const UNREADABLE_UNIT_COPY = `This row is for a value we escalate, but the unit on the report could not be read, so it could not be checked against a critical limit. Ask your doctor or the lab to confirm the unit on this row; if you feel unwell, call ${EMERGENCY_NUMBER_INDIA} or your local emergency number. This is health information, not medical advice.`;

const THRESHOLDS: Record<string, Threshold> = {
  hemoglobin: {
    canonicalUnit: "g/dL",
    low: 7,
    high: 20,
    scales: [
      { unit: /^g\/dl$/, factor: 1 },
      { unit: /^g\/l$/, factor: 0.1 },
    ],
    // HbA1c shares the word "hemoglobin" but is a different analyte with a
    // different unit; the "a1c"/glycated guards keep it out of this rule.
    matches: (name) =>
      isBloodComparable(name) &&
      !name.includes("a1c") &&
      !name.includes("glycated") &&
      !name.includes("glycosylated") &&
      (hasWord(name, "hemoglobin") ||
        hasWord(name, "haemoglobin") ||
        hasWord(name, "hb") ||
        hasWord(name, "hgb")),
    directive: (level) => LIMIT_COPY("haemoglobin", level),
  },
  potassium: {
    canonicalUnit: "mmol/L",
    low: 2.5,
    high: 6.5,
    scales: [
      { unit: /^mmol\/l$/, factor: 1 },
      { unit: /^meq\/l$/, factor: 1 },
    ],
    matches: (name) => isBloodComparable(name) && hasWord(name, "potassium"),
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
    matches: (name) => isBloodComparable(name) && hasWord(name, "sodium"),
    directive: (level) => LIMIT_COPY("sodium", level),
  },
  glucose: {
    canonicalUnit: "mg/dL",
    low: 40,
    high: 600,
    scales: [
      { unit: /^mg\/dl$/, factor: 1 },
      { unit: /^mg%$/, factor: 1 },
      { unit: /^mmol\/l$/, factor: 18.0182 },
    ],
    matches: (name) => isBloodComparable(name) && hasWord(name, "glucose"),
    directive: (level) => LIMIT_COPY("blood glucose", level),
  },
  platelets: {
    // Thresholds are written in thousands per microlitre, which is the unit
    // most Indian printouts use ("10^3/uL", "K/uL").
    canonicalUnit: "10^3/uL",
    low: 20,
    scales: [
      { unit: /^(10\^3|x10\^3|k)\/ul$/, factor: 1 },
      { unit: /^10\^9\/l$/, factor: 1 },
      { unit: /^10\^6\/ul$/, factor: 1000 },
      { unit: /^(mill\/cumm|million\/microliter|10\^6\/cumm)$/, factor: 1000 },
      { unit: /^\/(ul|µl|cmm)$/, factor: 0.001 },
    ],
    // Platelet *indices* (distribution width, mean volume) carry "platelet" in
    // their names but are not platelet counts.
    matches: (name) =>
      isBloodComparable(name) &&
      !/distribution|width|pdw|\bmpv\b|volume/.test(name) &&
      (hasWord(name, "platelets") || hasWord(name, "platelet") || hasWord(name, "plt")),
    directive: (level) => LIMIT_COPY("platelet count", level),
  },
  inr: {
    canonicalUnit: "dimensionless",
    high: 5,
    unitOptional: true,
    scales: [],
    matches: (name) => isBloodComparable(name) && hasWord(name, "inr"),
    directive: (level) => LIMIT_COPY("INR", level),
  },
  creatinine: {
    canonicalUnit: "mg/dL",
    high: 10,
    scales: [
      { unit: /^mg\/dl$/, factor: 1 },
      { unit: /^µmol\/l$/, factor: 1 / 88.4 },
      { unit: /^umol\/l$/, factor: 1 / 88.4 },
    ],
    matches: (name) =>
      isBloodComparable(name) &&
      hasWord(name, "creatinine") &&
      !name.includes("clearance") &&
      // Ratios such as the albumin/creatinine ratio are not a creatinine level.
      !name.includes("ratio"),
    directive: () => LIMIT_COPY("creatinine", null),
  },
};

function canonicalOf(name: string): string {
  return (name ?? "").trim().toLowerCase().replace(/\s+/g, " ");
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

  const threshold = thresholdFor(canonicalOf(analyte ?? ""));
  if (!threshold) return none;

  const key = unitKey(unit);
  if (threshold.unitOptional && !key) {
    return threshold.high !== undefined && value > threshold.high
      ? { level: "critical-high", critical: true, directive: threshold.directive("high") }
      : none;
  }

  const scale = threshold.scales.find((entry) => entry.unit.test(key));
  if (!scale) {
    // A unit we cannot interpret is not a reason to stay silent about a value we
    // otherwise escalate, and it is not a reason to claim it is critical either.
    return { level: "unit-unreadable", critical: false, directive: UNREADABLE_UNIT_COPY };
  }

  const normalizedValue = value * scale.factor;
  if (threshold.low !== undefined && normalizedValue < threshold.low) {
    return {
      level: "critical-low",
      critical: true,
      directive: threshold.directive("low"),
      normalizedValue,
    };
  }
  if (threshold.high !== undefined && normalizedValue > threshold.high) {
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
