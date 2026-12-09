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
  /** The report itself marked this row critical / panic. */
  labMarkedCritical?: boolean | null;
};

export type CriticalLab = {
  lab: CriticalLabLike;
  directive: string;
  /**
   * `critical-*` renders as an emergency; `unit-unreadable` and
   * `specimen-advisory` as a "check this row with a clinician" notice.
   */
  level: CriticalLevel;
};

/** True for a level that means an emergency directive, not a check-this notice. */
export function isCriticalLevel(level: CriticalLevel): boolean {
  return level === "critical-low" || level === "critical-high" || level === "critical-marked";
}

/**
 * The rows that must carry copy, in input order.
 *
 * Fail-closed choices, all deliberate:
 * - a lab whose value is not a finite number is skipped rather than guessed at;
 * - the analyte name is the canonical name when there is one, otherwise what was
 *   printed, because the classifier keys on the analyte;
 * - `unit` is passed through as-is, so a unit the classifier cannot read reaches
 *   its non-silent advisory path instead of being normalised here;
 * - identical rows are de-duplicated: a re-imported report must not stack the
 *   same alert twice, which trains a patient to ignore it.
 */
export function selectCriticalLabs(labs: CriticalLabLike[] | null | undefined): CriticalLab[] {
  const selected: CriticalLab[] = [];
  const seen = new Set<string>();
  for (const lab of labs ?? []) {
    const name = lab.canonicalName || lab.test || "";
    const value = toFiniteNumber(lab.value);
    if (value === null) continue;
    const decision = criticalValueDecision(name, value, lab.unit ?? null, {
      labMarkedCritical: lab.labMarkedCritical === true,
    });
    if (decision.level === "none" || !decision.directive) continue;
    const key = `${name.toLowerCase()}|${value}|${lab.unit ?? ""}|${decision.level}`;
    if (seen.has(key)) continue;
    seen.add(key);
    selected.push({ lab, directive: decision.directive, level: decision.level });
  }
  return selected;
}
