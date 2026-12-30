// Pure render over SERVER-computed selection items (ADR-0028
// addendum): callers (report detail route, public share RSC page)
// run the deterministic selection server-side and pass
// {directive, level} items here. The classifier chain (critical
// values -> analyte table + zod, ~26KB gz) therefore never enters
// client bundles — previously it shipped inside the reports page
// chunk via this component. This file only renders what it is
// given; the escalation rule and selection logic live server-side
// in the critical banner/value modules, both tested directly.
import { isCriticalLevel, type CriticalLevel } from "@/lib/critical-level";

export type CriticalBannerItem = {
  /** Database id for keying; null on the public share page (positional key). */
  _id?: string | null;
  directive: string;
  level: CriticalLevel;
};

export default function CriticalValuesBanner({ items }: { items: CriticalBannerItem[] }) {
  if (items.length === 0) return null;

  const critical = items.filter((row) => isCriticalLevel(row.level));
  const advisories = items.filter((row) => !isCriticalLevel(row.level));

  return (
    <div aria-live="assertive" className="mb-3 space-y-2">
      {critical.map(({ _id, directive }, index) => (
        <p
          key={_id != null ? _id : `critical-${index}`}
          role="alert"
          className="border-2 border-red-400 bg-red-50 p-3 text-sm font-semibold text-red-900"
        >
          {directive}
        </p>
      ))}
      {advisories.length > 0 && (
        <div className="border border-amber-300 bg-amber-50 p-3">
          <p className="text-sm font-semibold text-amber-950">
            {advisories.length === 1
              ? "One value needs a clinician's check"
              : `${advisories.length} values need a clinician's check`}
          </p>
          <ul className="mt-1 list-disc pl-5 text-sm text-amber-950">
            {advisories.map(({ _id, directive }, index) => (
              <li key={_id != null ? _id : `advisory-${index}`}>{directive}</li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
