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
  referenceRangeSource?: string | null;
};

export const NO_RANGE_COPY = "Not provided by the lab";

export function formatReferenceRange(lab: RangeLike): string {
  const min = lab.refMin ?? null;
  const max = lab.refMax ?? null;
  if (min === null && max === null) return NO_RANGE_COPY;
  if (min === null) return `< ${max}`;
  if (max === null) return `> ${min}`;
  return `${min}–${max}`;
}

/** True when the lab printed no interval, so the flag can only be "unknown". */
export function hasPrintedRange(lab: RangeLike): boolean {
  return (lab.refMin ?? null) !== null || (lab.refMax ?? null) !== null;
}
