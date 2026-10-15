"use client";

// P4 — critical-value banner for a single report.
//
// A separate component rather than a block inside the reports page: the reports
// page is already large, and a patient-safety surface deserves its own file that
// can be read in one screen and reused by the share page and the doctor packet.
//
// The escalation rule lives in the deterministic classifier and the selection
// logic lives in `@/lib/critical-banner`, both tested directly. This file only
// renders what they return.
import { selectCriticalLabs, type CriticalLabLike } from "@/lib/critical-banner";

export default function CriticalValuesBanner({ labs }: { labs: CriticalLabLike[] }) {
  const rows = selectCriticalLabs(labs);
  if (rows.length === 0) return null;

  const critical = rows.filter((row) => row.level !== "unit-unreadable");
  const unreadable = rows.filter((row) => row.level === "unit-unreadable");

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
      {unreadable.length > 0 && (
        <div className="border border-amber-300 bg-amber-50 p-3">
          <p className="text-sm font-semibold text-amber-950">
            {unreadable.length === 1
              ? "One value could not be checked against a critical limit"
              : `${unreadable.length} values could not be checked against a critical limit`}
          </p>
          <ul className="mt-1 list-disc pl-5 text-sm text-amber-950">
            {unreadable.map(({ lab, directive }, index) => (
              <li key={lab._id != null ? String(lab._id) : `unreadable-${index}`}>{directive}</li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
