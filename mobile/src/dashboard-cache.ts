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
