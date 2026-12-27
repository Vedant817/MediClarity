// P10 (T10.14): default-OFF insurance document structuring helper.
// Structures printed metadata and line items verbatim with provenance.
// Never adjudicates eligibility, medical necessity, or coverage decisions.
import { aiDisclaimer } from "../disclaimers.ts";
import { assertExpansionEnabled } from "./flags.ts";

export interface InsuranceLineItemInput {
  readonly sourceReportId: string;
  readonly description: string;
  readonly printedAmount?: number | null;
  readonly currency?: string | null;
  readonly serviceDate?: string | null;
}

export interface InsurancePacketResult {
  readonly packetVersion: "1.0";
  readonly coverageDecision: "not_determined";
  readonly medicalNecessityAssessment: "not_performed";
  readonly sourceReportIds: readonly string[];
  readonly items: ReadonlyArray<{
    readonly sourceReportId: string;
    readonly description: string;
    readonly printedAmount: number | null;
    readonly currency: string | null;
    readonly serviceDate: string | null;
  }>;
  readonly disclaimer: string;
}

export function buildInsuranceDocumentPacket(
  items: readonly InsuranceLineItemInput[],
  options: { enabled?: boolean } = {},
): InsurancePacketResult {
  assertExpansionEnabled("insurancePacket", options.enabled ?? false);
  const normalized = items.map((item) => {
    if (!item.sourceReportId.trim() || !item.description.trim()) {
      throw new Error("Insurance line items require sourceReportId and description");
    }
    const printedAmount =
      typeof item.printedAmount === "number" && Number.isFinite(item.printedAmount)
        ? item.printedAmount
        : null;
    return {
      sourceReportId: item.sourceReportId.trim(),
      description: item.description.trim(),
      printedAmount,
      currency: item.currency?.trim() || null,
      serviceDate: item.serviceDate?.trim() || null,
    };
  });
  const sourceReportIds = [...new Set(normalized.map((i) => i.sourceReportId))];
  return {
    packetVersion: "1.0",
    coverageDecision: "not_determined",
    medicalNecessityAssessment: "not_performed",
    sourceReportIds,
    items: normalized,
    disclaimer: aiDisclaimer("packet"),
  };
}
