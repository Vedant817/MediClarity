// No "use client": pure render over deterministic selection logic, so the
// public share page (RSC) keeps critical-values data server-side instead
// of shipping it to every anonymous viewer (perf audit item 6). Client
// pages importing this component still bundle it on their side.

// P4 — critical-value banner for a single report.
//
// A separate component rather than a block inside the reports page: the reports
// page is already large, and a patient-safety surface deserves its own file that
// can be read in one screen and reused by the share page and the doctor packet.
//
// The escalation rule lives in the deterministic classifier and the selection
// logic lives in `@/lib/critical-banner`, both tested directly. This file only
// renders what they return.
import { isCriticalLevel, selectCriticalLabs, type CriticalLabLike } from "@/lib/critical-banner";

export default function CriticalValuesBanner({ labs }: { labs: CriticalLabLike[] }) {
  const rows = selectCriticalLabs(labs);
  if (rows.length === 0) return null;

  const critical = rows.filter((row) => isCriticalLevel(row.level));
  const advisories = rows.filter((row) => !isCriticalLevel(row.level));

  return (
    <div aria-live="assertive" className="mb-3 space-y-2">
      {critical.map(({ lab, directive }, index) => (
        <p
          key={lab._id != null ? String(lab._id) : `critical-${index}`}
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
            {advisories.map(({ lab, directive }, index) => (
              <li key={lab._id != null ? String(lab._id) : `advisory-${index}`}>{directive}</li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
