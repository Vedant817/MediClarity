"use client";

// P4 — critical-value banner for a single report.
//
// A separate component rather than a block inside the reports page: the reports
// page is already ~350 lines and a patient-safety surface. Keeping this apart
// means the escalation rule has exactly one place to live, and the share page
// can reuse it.
//
// It reads a list of stored labs and shows only what the deterministic
// classifier marks critical. It never computes clinical risk itself — that is
// what criticalValueDecision is for, and it fails closed (see its tests).
import { criticalValueDecision } from "@/lib/critical-values";

/**
 * Structural minimum. Deliberately loose — the two callers pass different
 * shapes (the reports page passes serialised JSON, the share page passes a
 * Mongoose `.lean()` document with more fields), and a critical-value banner
 * must not be blocked by a type that is stricter than what it reads.
 */
export interface CriticalLab {
  _id?: unknown;
  test?: string | null;
  canonicalName?: string | null;
  value?: number | string | null;
  unit?: string | null;
}

export default function CriticalValuesBanner({ labs }: { labs: CriticalLab[] }) {
  const criticals = (labs ?? [])
    .map((lab) => {
      const name = lab.canonicalName || lab.test || "";
      const value = typeof lab.value === "number" ? lab.value : Number(lab.value);
      if (!Number.isFinite(value)) return null;
      const decision = criticalValueDecision(name, value, lab.unit ?? null);
      return decision.critical ? { lab, directive: decision.directive } : null;
    })
    .filter((item): item is { lab: CriticalLab; directive: string | null } => item !== null);

  if (criticals.length === 0) return null;

  return (
    <div role="alert" aria-live="assertive" className="mb-3 space-y-2">
      {criticals.map(({ lab, directive }, index) => (
        <p
          key={lab._id != null ? String(lab._id) : `critical-${index}`}
          className="border-2 border-red-400 bg-red-50 p-3 text-sm font-semibold text-red-900"
        >
          {directive}
        </p>
      ))}
    </div>
  );
}
