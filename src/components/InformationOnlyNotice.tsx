// The information-only notice, in one place.
//
// Every patient-facing surface that shows a value, a summary or a trend needs
// this line. It was previously copy-pasted per page, which is why two surfaces
// (the dashboard home card and the profile snapshot) shipped without it at all:
// nothing fails when a paragraph is missing, so nothing noticed.
//
// T4.8: the copy now comes from the shared disclaimer system; this component
// stays as the dashboard's range-aware wrapper around it.
import AiDisclaimer from "@/components/AiDisclaimer";

export default function InformationOnlyNotice({ className }: { className?: string }) {
  return <AiDisclaimer variant="reports" className={className} withRangePolicy />;
}
