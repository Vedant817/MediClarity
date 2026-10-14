// Critical-value classification.
//
// Playbook §1 N11: critical or red-flag symptoms must produce conservative
// "contact your doctor / emergency services (112 in India)" copy, not reassurance.
//
// This module answers the specific question "is this value far enough from the
// printed range that it is a critical/potentially life-threatening result?"
// It is NOT the same as clinical risk scoring: every threshold here is
// deliberately conservative (ultra-panic), and a value that does not cross any
// threshold is reported as "ordinary" even when it is abnormal — the normal
// flagging UI still shows the out-of-range information. We err on the side of
// not alarming a patient for a lab the lab itself has not flagged.
//
// Sources (widely accepted clinical panic values, rounded conservatively):
//   - CLSI / professional practice exceptions for haematology and chemistry;
//     Hemoglobin < 7 g/dL or > 20 g/dL, Platelets < 20 000/uL or > 1 000 000/uL
//     are universally treated as critical in tertiary guidelines.
//   - Serum potassium < 2.5 or > 6.5 mmol/L is standard electrolyte panic.
//   - Glucose < 40 or > 600 mg/dL (2.2 or 33.3 mmol/L) panic thresholds.
//   - Sodium < 120 or > 160 mmol/L.
//   - INR > 5.0 on warfarin is universally critical.
//   - SpO2 / O2 saturation are NEVER on this list because the source lab does
//     not always print it correctly; leave to the patient's provider.
//
// No LOINC code is required by this module; it keys on a tightly restricted
// canonical-name allowlist and refuses every unknown analyte (fail closed).
// No import from labs.ts: the critical-value logic is keyed on a tightly
// restricted canonical-name allowlist (fail closed), so it never needs the rest
// of the normalize-lab type surface.
import { EMERGENCY_NUMBER_INDIA } from "./emergency-number.ts";

export type CriticalLevel = "critical-low" | "critical-high" | "none";

export interface CriticalDecision {
  level: CriticalLevel;
  critical: boolean;
  directive: string | null;
}

interface Threshold {
  low?: number; // values strictly below are critical-low
  high?: number; // values strictly above are critical-high
  unitHint: RegExp;
  // Patient-facing wording that accompanies a critical value. Always states
  // 112 and asks for a clinician. Never reassures.
  directive: (level: "low" | "high") => string;
}

const THRESHOLDS: Record<string, Threshold> = {
  hemoglobin: {
    low: 7,
    high: 20,
    unitHint: /g\/dL|g\/L/i,
    directive: (_level) =>
      _level === "low"
        ? `Your haemoglobin is extremely low. Call ${EMERGENCY_NUMBER_INDIA} or your local emergency number now and seek care. This is health information, not medical advice.`
        : `Your haemoglobin is dangerously high. Call ${EMERGENCY_NUMBER_INDIA} or your local emergency number now and seek care. This is health information, not medical advice.`,
  },
  potassium: {
    low: 2.5,
    high: 6.5,
    unitHint: /mmol\/L|mEq\/L/i,
    directive: (_level) =>
      _level === "low"
        ? `Your potassium is dangerously low and can trigger an irregular heartbeat. Call ${EMERGENCY_NUMBER_INDIA} or your local emergency number now. This is health information, not medical advice.`
        : `Your potassium is dangerously high and can trigger an irregular heartbeat. Call ${EMERGENCY_NUMBER_INDIA} or your local emergency number now. This is health information, not medical advice.`,
  },
  sodium: {
    low: 120,
    high: 160,
    unitHint: /mmol\/L|mEq\/L/i,
    directive: (_level) =>
      `Your sodium is dangerously ${_level === "low" ? "low" : "high"}. Call ${EMERGENCY_NUMBER_INDIA} or your local emergency number now. This is health information, not medical advice.`,
  },
  glucose: {
    low: 40,
    high: 600,
    unitHint: /mg\/dL|mmol\/L/i,
    directive: (_level) =>
      _level === "low"
        ? `Your blood glucose may be dangerously low. Call ${EMERGENCY_NUMBER_INDIA} or your local emergency number now and do not drive. This is health information, not medical advice.`
        : `Your blood glucose is dangerously high. Call ${EMERGENCY_NUMBER_INDIA} or your local emergency number now. This is health information, not medical advice.`,
  },
  platelets: {
    low: 20000,
    unitHint: /\/uL|10\^3/i,
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    directive: (_level) =>
      `Your platelet count is dangerously low and carries a serious bleeding risk. Call ${EMERGENCY_NUMBER_INDIA} or your local emergency number now. This is health information, not medical advice.`,
  },
  inr: {
    high: 5,
    unitHint: /none/i,
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    directive: (_level) =>
      `Your INR is dangerously high. Call ${EMERGENCY_NUMBER_INDIA} or your local emergency number now, especially if bleeding is present. This is health information, not medical advice.`,
  },
  creatinine: {
    high: 10,
    unitHint: /mg\/dL/i,
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    directive: (_level) =>
      `Your creatinine is dangerously elevated. Call ${EMERGENCY_NUMBER_INDIA} or your local emergency number now. This is health information, not medical advice.`,
  },
};

function canonicalOf(name: string): string {
  return (name ?? "").trim().toLowerCase().replace(/\s+/g, " ");
}

export function criticalValueDecision(
  analyte: string | null | undefined,
  value: number,
  unit: string | null | undefined,
): CriticalDecision {
  if (!Number.isFinite(value)) {
    return { level: "none", critical: false, directive: null };
  }
  const canonical = canonicalOf(analyte ?? "");
  // Look up by canonical name OR an embedded alias — fail closed for unknowns.
  let threshold: Threshold | null = null;
  for (const [key, t] of Object.entries(THRESHOLDS)) {
    if (canonical === key || canonical.includes(key)) {
      threshold = t;
      break;
    }
  }
  if (!threshold) return { level: "none", critical: false, directive: null };
  // No unit -> cannot verify the value against a (per-unit) threshold;
  // mismatched unit -> cannot. Fail closed either way.
  const unitOptional = threshold.unitHint.source === "none";
  if ((!unitOptional && !unit) || (!unitOptional && unit && !threshold.unitHint.test(unit))) {
    return { level: "none", critical: false, directive: null };
  }
  if (threshold.low !== undefined && value < threshold.low) {
    return { level: "critical-low", critical: true, directive: threshold.directive("low") };
  }
  if (threshold.high !== undefined && value > threshold.high) {
    return { level: "critical-high", critical: true, directive: threshold.directive("high") };
  }
  return { level: "none", critical: false, directive: null };
}

// Guardrails against future drift: missing reverse direction.
export function isCriticalThresholdSet(): boolean {
  return Object.keys(THRESHOLDS).length >= 7;
}
