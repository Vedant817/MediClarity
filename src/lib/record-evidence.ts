// AI01/AI02: per-claim evidence and honest coverage for record chat.
// Evidence rows are the exact labs placed in the model context,
// resolved to their printed form, correction state and source page —
// persisted alongside the assistant message so restored sessions can
// re-verify sources instead of trusting prose. Everything here is
// derived from the caller's own rows only (tenant-scoped upstream).
import { formatPrintedLabValue } from "./lab-display.ts";

export type RecordEvidence = {
  labId: string;
  reportId: string;
  test: string;
  date: string | null;
  printedValue: string;
  printedUnit: string;
  corrected: boolean;
  page: number | null;
};

export type RecordCoverage = {
  reportsConsidered: number;
  reportsSearched: number;
  labsSearched: number;
  truncated: boolean;
};

export type EvidenceRow = {
  _id: unknown;
  reportId?: unknown;
  canonicalName?: string | null;
  test?: string | null;
  value?: number | string | null;
  unit?: string | null;
  confidence?: string | null;
  correctionCount?: number | null;
  date?: string | Date | null;
  original?: { value?: number | string | null; unit?: string | null } | null;
  normalization?: {
    unitConverted?: boolean | null;
    conversionFactor?: number | null;
    conversion?: string | null;
  } | null;
  sourceSpan?: { page?: number | null } | null;
};

const MAX_EVIDENCE = 40;

export function buildRecordEvidence(rows: EvidenceRow[]): RecordEvidence[] {
  return rows.slice(0, MAX_EVIDENCE).map((row) => {
    const printed = formatPrintedLabValue(row);
    return {
      labId: String(row._id ?? ""),
      reportId: String(row.reportId ?? ""),
      test: row.canonicalName || row.test || "Result",
      date:
        row.date instanceof Date
          ? row.date.toISOString().slice(0, 10)
          : typeof row.date === "string" && row.date
            ? row.date.slice(0, 10)
            : null,
      printedValue: printed.value,
      printedUnit: printed.unit,
      corrected: row.confidence === "corrected" || (row.correctionCount ?? 0) > 0,
      page: typeof row.sourceSpan?.page === "number" ? row.sourceSpan.page : null,
    };
  });
}
