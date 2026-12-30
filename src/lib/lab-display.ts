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
  /** Stored normalization provenance (converted flag + printed->canonical factor). */
  normalization?: {
    unitConverted?: boolean | null;
    conversionFactor?: number | null;
    conversion?: string | null;
  } | null;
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
/**
 * The corrected entry expressed back in PRINTED units, when the stored
 * row was unit-converted at normalization. Corrections are typed against
 * the printed form (the editor prefills it), but storage normalizes to
 * canonical SI — displaying the stored pair directly showed "5.33
 * mmol/L" for a 96 mg/dL correction (wave-2 web regression). Inverting
 * the exact stored factor restores the entered value (de-noised only);
 * null when no safe inverse exists (display then stays in stored units).
 */
/**
 * The unit the stored conversion factor converts FROM ("mg/dL" in
 * "mg/dL to mmol/L"). After a unit-changing correction the factor belongs
 * to the ENTERED unit, not the printed original (Codex P1 on PR #50:
 * entering 131 g/L on a g/dL row stores 13.1 g/dL with factor 0.1 —
 * labeling the inverse with the original unit would overstate tenfold).
 * The entered unit is read back from conversion provenance; without it
 * there is no safe inverse label and callers fall back to stored form.
 */
export function conversionFromUnit(normalization: LabDisplayInput["normalization"]): string | null {
  const from = normalization?.conversion?.split(" to ")[0]?.trim();
  return from ? from : null;
}

export function correctedPrintedForm(lab: LabDisplayInput): LabDisplayForm | null {
  const factorRaw = lab.normalization?.conversionFactor;
  const factor =
    typeof factorRaw === "number" && Number.isFinite(factorRaw) && factorRaw > 0 ? factorRaw : null;
  const numericValue = numeric(lab.value as number | string);
  const fromUnit = conversionFromUnit(lab.normalization);
  if (!factor || numericValue === null || !fromUnit) return null;
  return { value: Number((numericValue / factor).toPrecision(8)), unit: fromUnit };
}

export function labDisplayOptions(lab: LabDisplayInput): LabDisplayOptions {
  const corrected = (lab.correctionCount ?? 0) > 0 || lab.confidence === "corrected";
  const correctedPrinted = corrected ? correctedPrintedForm(lab) : null;
  const printed: LabDisplayForm = corrected
    ? (correctedPrinted ?? { value: lab.value, unit: lab.unit ?? "" })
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
  normalization?: {
    unitConverted?: boolean | null;
    conversionFactor?: number | null;
    conversion?: string | null;
  } | null;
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
    normalization: lab.normalization ?? null,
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

export type ReferenceBoundsInput = {
  refMin?: number | null;
  refMax?: number | null;
  original?: { refMin?: number | null; refMax?: number | null; unit?: string | null } | null;
  confidence?: string | null;
  correctionCount?: number | null;
  normalization?: {
    unitConverted?: boolean | null;
    conversionFactor?: number | null;
    conversion?: string | null;
  } | null;
};

/**
 * Reference bounds paired with the PRINTED display form (voice/chat
 * context prose). The authoritative bounds are the NORMALIZED refMin/
 * refMax: normalization deliberately prefers the parsed printed range
 * (refText) over raw extracted numerics, which survive only as provenance
 * in `original` and may be wrong (Codex P1 on PR #46: sodium refText
 * "135-145" with extracted 130-150 must surface 135-145). Bounds must
 * also stay in the displayed (printed) unit:
 * - corrected rows: stored bounds as-is (they belong to the current form);
 * - no unit conversion at normalization: stored bounds are already
 *   printed-unit (printed == canonical) — keep;
 * - conversion occurred: invert the exact stored conversion factor to
 *   land back in printed units;
 * - converted with no factor on record: omit rather than mismatch units.
 */
export function printedReferenceBounds(lab: ReferenceBoundsInput): {
  min: number | null;
  max: number | null;
} {
  const corrected = (lab.correctionCount ?? 0) > 0 || lab.confidence === "corrected";
  const factorRaw = lab.normalization?.conversionFactor;
  const factor =
    typeof factorRaw === "number" && Number.isFinite(factorRaw) && factorRaw > 0 ? factorRaw : null;
  const bound = (canonical: number | null | undefined): number | null => {
    if (canonical == null) return null;
    if (corrected) {
      // Displayed in the entered unit when the inverse exists (see
      // correctedPrintedForm); bounds follow the DISPLAYED unit.
      return factor && conversionFromUnit(lab.normalization)
        ? Number((canonical / factor).toPrecision(8))
        : canonical;
    }
    if (lab.normalization?.unitConverted === false) return canonical;
    // De-noise only (toPrecision 8 trims float residue from the round trip
    // printed x ()=> canonical  x ()=> printed). Measurement-display
    // rounding must NOT apply to thresholds: a printed bound of 1.234
    // mg/dL would come back 1.23 and invert the flag for a 1.232 result
    // (Codex P2 on PR #46).
    return factor ? Number((canonical / factor).toPrecision(8)) : null;
  };
  return {
    min: bound(lab.refMin),
    max: bound(lab.refMax),
  };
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
