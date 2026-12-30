// P4 T4.4 — display policy for lab values.
//
// Indian patients and doctors read the unit the lab printed (mg/dL for
// glucose/lipids, 10^3/uL for counts). The stored value is normalized for
// trends, so the display layer keeps both forms: printed first (the default),
// SI behind an explicit toggle. Pure functions so the policy is testable
// without a renderer.

export type LabDisplayInput = {
  value: number | string;
  unit?: string | null;
  /** The row exactly as printed on the document. */
  original?: { value: number; unit?: string | null } | null;
  /** UCUM form of the stored unit. */
  ucumUnit?: string | null;
  /** The stored value expressed in `ucumUnit`. */
  canonicalValue?: number | null;
  /**
   * Provenance tier / edit count. A corrected row must DISPLAY the
   * corrected current value, not the printed original (QA1 rerun2:
   * badge said "Corrected by you" while the headline still showed
   * the pre-correction printed value).
   */
  confidence?: string | null;
  correctionCount?: number | null;
};

export type LabDisplayForm = { value: number | string; unit: string };

export type LabDisplayOptions = {
  /** What the lab printed (the default). */
  printed: LabDisplayForm;
  /** The SI/UCUM form, when it differs meaningfully. */
  si: LabDisplayForm;
  /** Whether offering the toggle would show the reader anything new. */
  canToggle: boolean;
};

function numeric(value: number | string): number | null {
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function sameForm(a: LabDisplayForm, b: LabDisplayForm): boolean {
  const av = numeric(a.value);
  const bv = numeric(b.value);
  const sameValue =
    av !== null && bv !== null ? Math.abs(av - bv) <= Math.abs(bv) * 1e-9 : av === bv;
  return sameValue && a.unit.trim().toLowerCase() === b.unit.trim().toLowerCase();
}

/**
 * Both display forms for a lab row. `printed` wins whenever the document's
 * original row is stored; a legacy row without one falls back to the stored
 * (already normalized) value, and the toggle is hidden because there is
 * nothing else to show.
 */
export function labDisplayOptions(lab: LabDisplayInput): LabDisplayOptions {
  const corrected = (lab.correctionCount ?? 0) > 0 || lab.confidence === "corrected";
  const printed: LabDisplayForm = corrected
    ? { value: lab.value, unit: lab.unit ?? "" }
    : {
        value: lab.original?.value ?? lab.value,
        unit: lab.original?.unit ?? lab.unit ?? "",
      };
  const si: LabDisplayForm = {
    value: lab.canonicalValue ?? lab.value,
    unit: lab.ucumUnit ?? lab.unit ?? "",
  };
  const hasOriginal = lab.original != null;
  return { printed, si, canToggle: hasOriginal && !sameForm(printed, si) };
}

/**
 * Display rounding for converted/corrected values (F-SU-81): below 1, two
 * decimals destroys significant digits (0.014 TSH → 0.01), so keep 2
 * significant figures there; at/above 1, max 2 decimals. A non-zero result
 * is never rendered as zero. Presentation only — stored values unchanged.
 * (Mobile keeps a mirror of this algorithm in its Home screen.)
 */
export function roundConvertedDisplay(value: number): number {
  if (!Number.isFinite(value) || value === 0) return value;
  if (Math.abs(value) < 1) {
    const sig = Number(value.toPrecision(2));
    return sig === 0 ? value : sig;
  }
  const rounded = Number(value.toFixed(2));
  return rounded === 0 ? value : rounded;
}

/** String form of {@link roundConvertedDisplay} for unknown-typed inputs. */
export function formatConvertedValue(raw: unknown): string {
  const n = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(n)) return String(raw ?? "");
  if (n === 0) return "0";
  return String(roundConvertedDisplay(n));
}

/**
 * Printed-form value+unit as display strings for prose contexts (chat
 * context lines, fallback summaries): the stored normalized float must
 * never reach patient-facing text raw (wave-1 strong QA W06). Numeric
 * values pass through {@link formatConvertedValue} rounding; the unit is
 * the printed unit whenever the original row survives.
 */
export function formatPrintedLabValue(lab: {
  value?: number | string | null;
  unit?: string | null;
  original?: { value?: number | string | null; unit?: string | null } | null;
  ucumUnit?: string | null;
  canonicalValue?: number | string | null;
  confidence?: string | null;
  correctionCount?: number | null;
}): { value: string; unit: string } {
  const original = lab.original ?? null;
  const input: LabDisplayInput = {
    value: lab.value ?? "",
    unit: lab.unit ?? null,
    original: original
      ? {
          value:
            typeof original.value === "number"
              ? original.value
              : Number(original.value ?? lab.value ?? 0),
          unit: original.unit ?? null,
        }
      : null,
    ucumUnit: lab.ucumUnit ?? null,
    canonicalValue: typeof lab.canonicalValue === "number" ? lab.canonicalValue : null,
    confidence: lab.confidence ?? null,
    correctionCount: lab.correctionCount ?? null,
  };
  const printed = labDisplay(input, "printed");
  const raw = printed.value;
  // Precision policy (Codex P2 on PR #46): values that come from the
  // document itself — the printed original, or a user-entered correction —
  // are quoted verbatim, exactly as the Labs tab shows them. Rounding is
  // only for legacy rows whose stored normalized float has no printed
  // source; applying it to originals made chat context disagree with the
  // report (0.0149 -> 0.015).
  const corrected = (lab.correctionCount ?? 0) > 0 || lab.confidence === "corrected";
  const fromOriginal = !corrected && original !== null && original.value != null;
  const value =
    raw == null || raw === ""
      ? "?"
      : corrected || fromOriginal
        ? String(raw)
        : formatConvertedValue(raw);
  return { value, unit: printed.unit };
}

/** The form to render for a given toggle state. */
export function labDisplay(
  lab: LabDisplayInput,
  mode: "printed" | "si",
): { value: number | string; unit: string; canToggle: boolean } {
  const options = labDisplayOptions(lab);
  if (mode === "si" && options.canToggle) {
    return { ...options.si, canToggle: true };
  }
  return { ...options.printed, canToggle: options.canToggle };
}
