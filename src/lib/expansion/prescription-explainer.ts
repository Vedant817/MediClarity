// P10 T10.4: default-OFF non-prescribing prescription text explainer policy.
// Never recommends starting, stopping, or changing a dose; missing fields stay explicit.
import { aiDisclaimer } from "../disclaimers.ts";
import { assertExpansionEnabled } from "./flags.ts";

export const NOT_PROVIDED_ON_RX = "not provided on prescription";
export const DOSE_CHANGE_REFUSAL =
  "I cannot advise starting, stopping, or changing a medication dose. Please ask your prescribing doctor or pharmacist.";

const DOSING_ADVICE_REQUEST_RE =
  /\b(?:should i (?:stop|skip|double|increase|decrease|reduce|take|start)|can i (?:stop|skip|double|increase|decrease|reduce|take|start)|change my dose|what dose should|how much should i take|replace this medicine|substitute for)\b/i;

export interface PrescriptionLineInput {
  readonly printedName: string;
  readonly printedDose?: string | null;
  readonly printedFrequency?: string | null;
  readonly printedDuration?: string | null;
}

export interface PrescriptionLineOutput {
  readonly printedName: string;
  readonly printedDose: string;
  readonly printedFrequency: string;
  readonly printedDuration: string;
  readonly missingFields: readonly string[];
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
  readonly disclaimer: string;
} {
  assertExpansionEnabled("prescriptionExplainer", options.enabled ?? false);
  const out: PrescriptionLineOutput[] = lines.map((line) => {
    const missingFields: string[] = [];
    const dose = line.printedDose?.trim() || "";
    const freq = line.printedFrequency?.trim() || "";
    const dur = line.printedDuration?.trim() || "";
    if (!dose) missingFields.push("dose");
    if (!freq) missingFields.push("frequency");
    if (!dur) missingFields.push("duration");
    return {
      printedName: line.printedName.trim(),
      printedDose: dose || NOT_PROVIDED_ON_RX,
      printedFrequency: freq || NOT_PROVIDED_ON_RX,
      printedDuration: dur || NOT_PROVIDED_ON_RX,
      missingFields,
    };
  });
  return {
    lines: out,
    disclaimer: aiDisclaimer("meds"),
  };
}
