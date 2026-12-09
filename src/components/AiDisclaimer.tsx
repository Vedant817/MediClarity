// P4 T4.8 — the shared disclaimer component (N4).
//
// Every patient-facing AI surface renders one of these. The copy lives in
// src/lib/disclaimers.ts; this component only presents it.

import { aiDisclaimer, rangeDisclaimer, type DisclaimerVariant } from "@/lib/disclaimers";

type Props = {
  variant?: DisclaimerVariant;
  className?: string;
  /** Include the no-range policy sentence (report/trend tables). */
  withRangePolicy?: boolean;
};

const DEFAULT_CLASS = "border border-amber-200 bg-amber-50 p-3 text-xs leading-6 text-amber-950";

export default function AiDisclaimer({ variant = "api", className, withRangePolicy }: Props) {
  return (
    <p className={className ?? DEFAULT_CLASS} role="note">
      {aiDisclaimer(variant)}
      {withRangePolicy ? <> {rangeDisclaimer()}</> : null}
    </p>
  );
}
