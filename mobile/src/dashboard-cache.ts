// Module-level invalidation flag: a successful upload marks the
// dashboard stale so the next Home focus shows the skeleton instead of
// pre-upload numbers while refetching (no stale first paint).
let stale = false;

export function markDashboardStale(): void {
  stale = true;
}

export function consumeDashboardStale(): boolean {
  const wasStale = stale;
  stale = false;
  return wasStale;
}

/** Drop any pending invalidation (call on sign-out so the flag never
 * carries across accounts within one JS context). */
export function clearDashboardStale(): void {
  stale = false;
}
