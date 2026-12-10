// How a reference range is shown on every patient-facing surface.
//
// Non-negotiable: a range is only ever the one the lab printed. When the lab
// printed no interval the honest thing to say is that — never a dash, never a
// blank cell that reads like "no range worth mentioning", and never a guessed
// range. `referenceRangeSource` on the stored row records which of the two
// happened, and this formatter is the single place that turns it into copy.
//
// One-sided ranges are common on Indian printouts ("<200", ">40"). They are
// shown as printed rather than widened into a two-sided interval.
export type RangeLike = {
  refMin?: number | null;
  refMax?: number | null;
  /** The printed range cell, verbatim (T4.5). */
  refText?: string | null;
  referenceRangeSource?: string | null;
};

export const NO_RANGE_COPY = "Not provided by the lab";

export function formatReferenceRange(lab: RangeLike): string {
  // `not_provided` is the extractor's explicit finding that the lab printed no
  // interval; stray bounds on such a row are extraction noise, not a range the
  // lab printed, so they are never shown.
  if (lab.referenceRangeSource === "not_provided") return NO_RANGE_COPY;
  // The document's own text is the most faithful form, units and bands
  // included; it was never invented because it is copied verbatim.
  if (lab.refText?.trim()) return lab.refText.trim();
  const min = lab.refMin ?? null;
  const max = lab.refMax ?? null;
  if (min === null && max === null) return NO_RANGE_COPY;
  if (min === null) return `< ${max}`;
  if (max === null) return `> ${min}`;
  return `${min}–${max}`;
}

/** True when the lab printed no interval, so the flag can only be "unknown". */
export function hasPrintedRange(lab: RangeLike): boolean {
  if (lab.referenceRangeSource === "not_provided") return false;
  // The printed text counts too: the formatter shows it verbatim.
  return (
    (lab.refText?.trim().length ?? 0) > 0 ||
    (lab.refMin ?? null) !== null ||
    (lab.refMax ?? null) !== null
  );
}
