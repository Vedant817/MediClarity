// ADR-0043 Tier 1 — Default-OFF hospital discharge summary structuring helper.
// CRITICAL SAFETY INVARIANT: separates discontinued/inpatient medications from
// active take-home discharge medications so stopped hospital drugs are never
// mixed into the patient's home medication list.
import { aiDisclaimer } from "../disclaimers.ts";
import { EMERGENCY_NUMBER_INDIA } from "../emergency-number.ts";
import { assertExpansionEnabled } from "./flags.ts";

export interface DischargeMedicationEntry {
  readonly rawText: string;
  readonly status: "discharge_active" | "inpatient_stopped" | "unknown";
}

export interface DischargeSummaryResult {
  readonly abdmHiType: "DischargeSummary";
  readonly admittedAt: string | null;
  readonly dischargedAt: string | null;
  readonly procedures: readonly string[];
  readonly takeHomeDischargeMeds: readonly DischargeMedicationEntry[];
  readonly discontinuedInpatientMeds: readonly DischargeMedicationEntry[];
  readonly unclassifiedMeds: readonly DischargeMedicationEntry[];
  readonly followUpInstructions: readonly string[];
  readonly printedWarningSigns: readonly string[];
  readonly urgentCopy: string | null;
  readonly disclaimer: string;
}

const STOPPED_RE =
  /\b(?:stopped|discontinued|held|withheld|omitted|inpatient\s+only|given\s+during\s+stay|completed\s+in\s+hospital)\b/i;

function firstMatch(text: string, re: RegExp): string | null {
  const m = re.exec(text);
  return m?.[1]?.trim() || null;
}

function splitNonEmpty(lines: readonly string[]): string[] {
  return lines.map((l) => l.trim()).filter((l) => l.length > 0);
}

/**
 * Deterministically structure printed discharge summary text without adding
 * clinical advice or altering follow-up urgency (Playbook §1 N1/N4/N11).
 */
export function structureDischargeSummary(
  rawText: string,
  options: { enabled?: boolean } = {},
): DischargeSummaryResult {
  assertExpansionEnabled("dischargeSummary", options.enabled ?? false);
  const text = String(rawText ?? "");
  const admittedAt = firstMatch(
    text,
    /(?:date\s+of\s+admission|admitted(?:\s+on)?|doa)\s*[:\-]\s*([^\r\n]+)/i,
  );
  const dischargedAt = firstMatch(
    text,
    /(?:date\s+of\s+discharge|discharged(?:\s+on)?|dod)\s*[:\-]\s*([^\r\n]+)/i,
  );

  type Section =
    "procedures" | "discharge_meds" | "inpatient_meds" | "follow_up" | "warnings" | null;
  const buckets: Record<Exclude<Section, null>, string[]> = {
    procedures: [],
    discharge_meds: [],
    inpatient_meds: [],
    follow_up: [],
    warnings: [],
  };

  let section: Section = null;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (/^(?:procedures?|surgery|operative\s+notes?)\s*[:\-]?\s*$/i.test(line)) {
      section = "procedures";
      continue;
    }
    if (
      /^(?:medications?\s+(?:during\s+(?:stay|hospitalization)|inpatient|stopped|discontinued)|inpatient\s+medications?|drugs?\s+stopped)\s*[:\-]?\s*$/i.test(
        line,
      )
    ) {
      section = "inpatient_meds";
      continue;
    }
    if (
      /^(?:discharge\s+medications?|medications?\s+on\s+discharge|take[- ]home\s+medications?|advice\s+on\s+discharge\s+meds?)\s*[:\-]?\s*$/i.test(
        line,
      )
    ) {
      section = "discharge_meds";
      continue;
    }
    if (/^(?:follow[- ]?up|review\s+advice|next\s+visit)\s*[:\-]?\s*$/i.test(line)) {
      section = "follow_up";
      continue;
    }
    if (
      /^(?:warning\s+signs?|red\s+flags?|when\s+to\s+seek\s+(?:urgent|emergency)\s+care|return\s+immediately\s+if)\s*[:\-]?\s*$/i.test(
        line,
      )
    ) {
      section = "warnings";
      continue;
    }
    if (section) {
      buckets[section].push(line.replace(/^[-*•\d.)]+\s*/, "").trim());
    }
  }

  const takeHomeDischargeMeds: DischargeMedicationEntry[] = [];
  const discontinuedInpatientMeds: DischargeMedicationEntry[] = [];
  const unclassifiedMeds: DischargeMedicationEntry[] = [];

  for (const entry of splitNonEmpty(buckets.inpatient_meds)) {
    discontinuedInpatientMeds.push({ rawText: entry, status: "inpatient_stopped" });
  }
  for (const entry of splitNonEmpty(buckets.discharge_meds)) {
    if (STOPPED_RE.test(entry)) {
      // Never leak a stopped drug line into the active take-home list.
      discontinuedInpatientMeds.push({ rawText: entry, status: "inpatient_stopped" });
    } else if (/^[- ]*$/.test(entry)) {
      continue;
    } else {
      takeHomeDischargeMeds.push({ rawText: entry, status: "discharge_active" });
    }
  }

  const printedWarningSigns = splitNonEmpty(buckets.warnings);
  const urgentCopy =
    printedWarningSigns.length > 0
      ? `This discharge summary lists warning signs printed by the hospital. Follow the printed instructions promptly; for urgent symptoms, call ${EMERGENCY_NUMBER_INDIA} or go to the nearest emergency department.`
      : null;

  return {
    abdmHiType: "DischargeSummary",
    admittedAt,
    dischargedAt,
    procedures: splitNonEmpty(buckets.procedures),
    takeHomeDischargeMeds,
    discontinuedInpatientMeds,
    unclassifiedMeds,
    followUpInstructions: splitNonEmpty(buckets.follow_up),
    printedWarningSigns,
    urgentCopy,
    disclaimer: aiDisclaimer("summary"),
  };
}
