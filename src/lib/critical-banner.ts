// P4 — the selection logic behind the critical-value banner.
//
// Split out of the component so it can be tested directly: the component is JSX
// and cannot run in the plain-node test suite, and "does the banner show the
// right rows" is the part that actually protects a patient. The component keeps
// only presentation.
import { criticalValueDecision, toFiniteNumber, type CriticalLevel } from "./critical-values.ts";

/** Structural minimum: the callers pass different shapes (JSON vs lean docs). */
export type CriticalLabLike = {
  _id?: unknown;
  test?: string | null;
  canonicalName?: string | null;
  value?: number | string | null;
  unit?: string | null;
};

export type CriticalLab = {
  lab: CriticalLabLike;
  directive: string;
  /** `critical-*` renders as an emergency; `unit-unreadable` as a check-this row. */
  level: CriticalLevel;
};

/**
 * The rows that must carry copy, in input order.
 *
 * Fail-closed choices, all deliberate:
 * - a lab whose value is not a finite number is skipped rather than guessed at;
 * - the analyte name is the canonical name when there is one, otherwise what was
 *   printed, because the classifier keys on the analyte;
 * - `unit` is passed through as-is, so a unit the classifier cannot read reaches
 *   its non-silent advisory path instead of being normalised here.
 */
export function selectCriticalLabs(labs: CriticalLabLike[] | null | undefined): CriticalLab[] {
  const selected: CriticalLab[] = [];
  for (const lab of labs ?? []) {
    const name = lab.canonicalName || lab.test || "";
    const value = toFiniteNumber(lab.value);
    if (value === null) continue;
    const decision = criticalValueDecision(name, value, lab.unit ?? null);
    if (decision.level !== "none" && decision.directive) {
      selected.push({ lab, directive: decision.directive, level: decision.level });
    }
  }
  return selected;
}
