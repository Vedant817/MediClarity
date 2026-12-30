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
