// Module-level invalidation flag: a successful upload marks the
// dashboard stale so the next Home focus shows the skeleton instead of
// pre-upload numbers while refetching (no stale first paint).
let stale = false;

export function markDashboardStale(): void {
  stale = true;
  // Uploads change both the dashboard counts and the reports list:
  // force both to refetch on next focus regardless of freshness.
  lastLoadedAt.dashboard = null;
  lastLoadedAt.reports = null;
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
  lastLoadedAt.dashboard = null;
  lastLoadedAt.reports = null;
}

// Focus-refetch window (perf, F-SU-171): Home and the reports list
// previously refetched on EVERY focus (measured on emulator: exactly
// 1 request per tab switch, even seconds apart). Within this window
// a focus reuses the last load; pull-to-refresh always bypasses.
// Invalidation stays authoritative: markDashboardStale (upload,
// correction save) and clearDashboardStale (sign-out/deletion) reset
// the timestamps, so no edit made on this device can be hidden.
// Server-side edits from another device lag at most this window.
export const FOCUS_REFETCH_WINDOW_MS = 30_000;

const lastLoadedAt: Record<"dashboard" | "reports", number | null> = {
  dashboard: null,
  reports: null,
};

export function markLoaded(kind: "dashboard" | "reports"): void {
  lastLoadedAt[kind] = Date.now();
}

export function isFresh(kind: "dashboard" | "reports"): boolean {
  const at = lastLoadedAt[kind];
  return at !== null && Date.now() - at < FOCUS_REFETCH_WINDOW_MS;
}
