// Leaf module for the critical-level vocabulary: the type + emergency
// predicate, with zero imports, so client components can classify
// server-computed banner items without pulling the analyte table /
// zod classifier chain into their bundle (ADR-0028 addendum split).

export type CriticalLevel =
  | "critical-low"
  | "critical-high"
  | "critical-marked"
  | "unit-unreadable"
  | "specimen-advisory"
  | "none";

/** True for a level that means an emergency directive, not a check-this notice. */
export function isCriticalLevel(level: CriticalLevel): boolean {
  return level === "critical-low" || level === "critical-high" || level === "critical-marked";
}
