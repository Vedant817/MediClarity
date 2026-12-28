// P10 (T10.14): default-OFF insurance document structuring helper.
// Structures printed metadata and line items verbatim with provenance.
// Never adjudicates eligibility, medical necessity, or coverage decisions.
import { aiDisclaimer } from "../disclaimers.ts";
import { assertExpansionEnabled } from "./flags.ts";

export type InvoiceLineKind = "charge" | "subtotal" | "tax" | "total" | "discount";

export interface InsuranceLineItemInput {
  readonly sourceReportId: string;
  readonly description: string;
  readonly printedAmount?: number | null;
  readonly currency?: string | null;
  readonly serviceDate?: string | null;
  readonly lineKind?: InvoiceLineKind;
}

export interface InsurancePacketItem {
  readonly sourceReportId: string;
  readonly description: string;
  readonly printedAmount: number | null;
  readonly currency: string | null;
  readonly serviceDate: string | null;
  readonly lineKind: InvoiceLineKind;
  /** True when line is a subtotal/total or exact duplicate summary line to avoid double-counting. */
  readonly excludedFromSum: boolean;
}

export interface InsurancePacketResult {
  readonly packetVersion: "1.1";
  readonly abdmHiType: "Invoice";
  readonly coverageDecision: "not_determined";
  readonly medicalNecessityAssessment: "not_performed";
  readonly sourceReportIds: readonly string[];
  readonly items: readonly InsurancePacketItem[];
  readonly duplicateLinesDetected: number;
  /** Sum of non-summary charge/tax/discount lines only when all summed items share one currency. */
  readonly computedNonSummarySum: number | null;
  readonly disclaimer: string;
}

export function classifyInvoiceLineKind(description: string): InvoiceLineKind {
  const lower = description.trim().toLowerCase();
  if (
    /\b(?:grand\s+total|net\s+payable|amount\s+payable|final\s+total|total\s+amount|balance\s+due)\b/.test(
      lower,
    )
  ) {
    return "total";
  }
  if (/\b(?:sub[\s-]?total|page\s+total|brought\s+forward|carried\s+forward)\b/.test(lower)) {
    return "subtotal";
  }
  if (/\b(?:cgst|sgst|igst|gst\b|vat\b|tax\b)\b/.test(lower)) {
    return "tax";
  }
  if (/\b(?:discount|concession|rebate)\b/.test(lower)) {
    return "discount";
  }
  return "charge";
}

export function buildInsuranceDocumentPacket(
  items: readonly InsuranceLineItemInput[],
  options: { enabled?: boolean } = {},
): InsurancePacketResult {
  assertExpansionEnabled("insurancePacket", options.enabled ?? false);
  const seenSummaryKeys = new Set<string>();
  let duplicateLinesDetected = 0;

  const normalized: InsurancePacketItem[] = items.map((item) => {
    if (!item.sourceReportId.trim() || !item.description.trim()) {
      throw new Error("Insurance line items require sourceReportId and description");
    }
    const sourceReportId = item.sourceReportId.trim();
    const description = item.description.trim();
    const printedAmount =
      typeof item.printedAmount === "number" && Number.isFinite(item.printedAmount)
        ? item.printedAmount
        : null;
    const currency = item.currency?.trim() || null;
    const serviceDate = item.serviceDate?.trim() || null;
    const lineKind = item.lineKind ?? classifyInvoiceLineKind(description);
    const isSummary = lineKind === "subtotal" || lineKind === "total";
    const dupKey = `${sourceReportId}|${lineKind}|${description.toLowerCase()}|${printedAmount ?? ""}`;
    let excludedFromSum = isSummary;
    if (isSummary && seenSummaryKeys.has(dupKey)) {
      duplicateLinesDetected += 1;
    } else if (!isSummary && seenSummaryKeys.has(dupKey)) {
      duplicateLinesDetected += 1;
      excludedFromSum = true;
    }
    seenSummaryKeys.add(dupKey);
    return {
      sourceReportId,
      description,
      printedAmount,
      currency,
      serviceDate,
      lineKind,
      excludedFromSum,
    };
  });

  const summable = normalized.filter(
    (item) => !item.excludedFromSum && item.printedAmount !== null,
  );
  const currencies = new Set(summable.map((item) => item.currency ?? ""));
  const computedNonSummarySum =
    summable.length > 0 && currencies.size === 1
      ? Math.round(summable.reduce((acc, item) => acc + (item.printedAmount ?? 0), 0) * 100) / 100
      : null;

  const sourceReportIds = [...new Set(normalized.map((i) => i.sourceReportId))];
  return {
    packetVersion: "1.1",
    abdmHiType: "Invoice",
    coverageDecision: "not_determined",
    medicalNecessityAssessment: "not_performed",
    sourceReportIds,
    items: normalized,
    duplicateLinesDetected,
    computedNonSummarySum,
    disclaimer: aiDisclaimer("packet"),
  };
}
