// The information-only notice, in one place.
//
// Every patient-facing surface that shows a value, a summary or a trend needs
// this line. It was previously copy-pasted per page, which is why two surfaces
// (the dashboard home card and the profile snapshot) shipped without it at all:
// nothing fails when a paragraph is missing, so nothing noticed.
import { NO_RANGE_COPY } from "@/lib/range-display";
export default function InformationOnlyNotice({ className }: { className?: string }) {
  return (
    <p
      className={
        className ?? "border border-amber-200 bg-amber-50 p-3 text-xs leading-6 text-amber-950"
      }
    >
      For information only, not medical advice. Your lab report is the source of record — a
      qualified clinician should interpret these results in full clinical context. Where the
      laboratory printed no reference interval, MediClarity shows &ldquo;{NO_RANGE_COPY}&rdquo;
      rather than guessing one.
    </p>
  );
}
