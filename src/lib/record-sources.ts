// P6: what a record-chat answer was grounded in.
//
// The server selects the reports, medications and appointments it puts in the
// prompt; this describes that selection for the UI. It deliberately carries no
// ids and no values: a label and a date are enough to recognize a report, and
// nothing here can leak more than the user already sees.
//
// Idea source: the grounding/citation capability of MedGemma 2 (Google, Dec
// 2026, HAI-DEF). No MedGemma code or weights are used.

export type RecordSource = {
  type: "report" | "medications" | "appointments";
  label: string;
  date?: string | null;
  count?: number;
};

export type RecordSourceInput = {
  reports: Array<{ label: string; date?: string | null }>;
  medicationCount: number;
  appointmentCount: number;
};

const MAX_LABEL = 120;

function cleanLabel(value: string): string {
  return value.replace(/\s+/g, " ").trim().slice(0, MAX_LABEL);
}

/** A compact, ordered description of the attached context. */
export function recordSources(input: RecordSourceInput): RecordSource[] {
  const sources: RecordSource[] = [];
  for (const report of input.reports ?? []) {
    const label = cleanLabel(report.label ?? "");
    if (!label) continue;
    sources.push({ type: "report", label, date: report.date ?? null });
    if (sources.length >= 6) break;
  }
  if (input.medicationCount > 0) {
    sources.push({
      type: "medications",
      label: `${input.medicationCount} active medication${input.medicationCount === 1 ? "" : "s"}`,
      count: input.medicationCount,
    });
  }
  if (input.appointmentCount > 0) {
    sources.push({
      type: "appointments",
      label: `${input.appointmentCount} upcoming appointment${input.appointmentCount === 1 ? "" : "s"}`,
      count: input.appointmentCount,
    });
  }
  return sources;
}
