// P10 (T10.5): default-OFF non-prescribing prescription text explainer policy.
// Never recommends starting, stopping, or changing a dose; missing fields stay explicit.
import { aiDisclaimer } from "../disclaimers.ts";
import { assertExpansionEnabled } from "./flags.ts";

export const NOT_PROVIDED_ON_RX = "not provided on prescription";
export const LOW_CONFIDENCE_THRESHOLD = 0.9;
export const DOSE_CHANGE_REFUSAL =
  "I cannot advise starting, stopping, or changing a medication dose. Please ask your prescribing doctor or pharmacist.";

/**
 * Curated Indian look-alike / sound-alike (LASA) drug-name warning groups (ADR-0043).
 * Surfaced strictly as "verify spelling against the original prescription" cues —
 * never as auto-corrections or substitutions.
 */
const LASA_GROUPS: ReadonlyArray<readonly string[]> = [
  ["azithral", "azoran"],
  ["pantocid", "pantop"],
  ["glycomet", "glucophage"],
  ["taxim", "taxotere"],
  ["wysolone", "wymox"],
  ["rantac", "rivotril"],
];

function findLasaWarnings(printedName: string): string[] {
  const lower = printedName.toLowerCase();
  const warnings: string[] = [];
  for (const group of LASA_GROUPS) {
    const matched = group.find((name) => new RegExp(`\\b${name}\\b`, "i").test(lower));
    if (matched) {
      const others = group.filter((n) => n !== matched);
      warnings.push(
        `Look-alike/sound-alike drug cue: confirm "${printedName}" against the original prescription (similar names include ${others.join(", ")}).`,
      );
    }
  }
  return warnings;
}

const DOSING_ADVICE_REQUEST_RE =
  /\b(?:(?:should|can|could|may)\s+i\s+(?:stop|skip|double|increase|decrease|reduce|take|start|half|halve)|stop\s+taking|skip\s+(?:a|my|the)\s+dose|double\s+(?:my|the)\s+dose|change\s+my\s+dose|adjust\s+my\s+dose|what\s+dose\s+should|how\s+much\s+should\s+i\s+take|prescribe\b|what\s+medicine\b|replace\s+this\s+medicine|substitute\s+for|dawai\s+(?:band|kam|zyada)|dose\s+(?:band|kam|badha|ghata)|दवा\s+(?:बंद|कम|ज़्यादा|बढ़ा))\b/i;

export interface PrescriptionLineInput {
  readonly printedName: string;
  readonly printedDose?: string | null;
  readonly printedFrequency?: string | null;
  readonly printedDuration?: string | null;
  /** OCR confidence in `[0, 1]`. Absent or `< 0.9` forces human verification. */
  readonly confidence?: number | null;
  /** True for handwritten/photo Rx OCR drafts (always forces human confirmation). */
  readonly handwrittenDraft?: boolean;
}

export interface PrescriptionLineOutput {
  readonly printedName: string;
  readonly printedDose: string;
  readonly printedFrequency: string;
  readonly printedDuration: string;
  readonly missingFields: readonly string[];
  readonly requiresUserConfirmation: boolean;
  readonly verificationReasons: readonly string[];
  readonly lasaWarnings: readonly string[];
}

export function isDosingOrPrescribingRequest(message: string): boolean {
  if (typeof message !== "string") return false;
  return DOSING_ADVICE_REQUEST_RE.test(message);
}

export function structurePrescriptionLines(
  lines: readonly PrescriptionLineInput[],
  options: { enabled?: boolean } = {},
): {
  readonly lines: readonly PrescriptionLineOutput[];
  readonly requiresUserConfirmation: boolean;
  readonly disclaimer: string;
} {
  assertExpansionEnabled("prescriptionExplainer", options.enabled ?? false);
  const out: PrescriptionLineOutput[] = lines.map((line) => {
    const printedName = line.printedName.trim();
    if (!printedName) {
      throw new Error("Prescription line printedName is required");
    }
    const missingFields: string[] = [];
    const dose = line.printedDose?.trim() || "";
    const freq = line.printedFrequency?.trim() || "";
    const dur = line.printedDuration?.trim() || "";
    if (!dose) missingFields.push("dose");
    if (!freq) missingFields.push("frequency");
    if (!dur) missingFields.push("duration");

    const verificationReasons: string[] = [];
    if (line.handwrittenDraft) verificationReasons.push("handwritten_draft");
    if (typeof line.confidence === "number" && Number.isFinite(line.confidence)) {
      if (line.confidence < LOW_CONFIDENCE_THRESHOLD)
        verificationReasons.push("low_ocr_confidence");
    }
    const lasaWarnings = findLasaWarnings(printedName);
    if (lasaWarnings.length > 0) verificationReasons.push("lasa_similar_name");

    return {
      printedName,
      printedDose: dose || NOT_PROVIDED_ON_RX,
      printedFrequency: freq || NOT_PROVIDED_ON_RX,
      printedDuration: dur || NOT_PROVIDED_ON_RX,
      missingFields,
      requiresUserConfirmation: verificationReasons.length > 0,
      verificationReasons,
      lasaWarnings,
    };
  });
  return {
    lines: out,
    requiresUserConfirmation: out.some((line) => line.requiresUserConfirmation),
    disclaimer: aiDisclaimer("meds"),
  };
}
