/**
 * F05 health timeline (Stage 3, reliability plan §6): one
 * cursor-based event feed across reports, corrections,
 * appointments, consultation notes, medication changes and
 * reminder completions — projected from the owning collections,
 * never copied into a second store.
 *
 * Ordering (honest, stable): dated events first by effective day
 * descending, then recorded instant descending, then stable event
 * id descending. Undated events (no effective day) follow, ordered
 * by recorded instant. Same-day ties therefore resolve by when the
 * event was recorded, and effective vs recorded dates are carried
 * separately so an old report uploaded today sorts by its report
 * date while still showing its upload day.
 */

export const TIMELINE_KINDS = [
  "report",
  "correction",
  "appointment",
  "consultation_note",
  "medication_confirmed",
  "medication_added",
  "medication_stopped",
  "reminder_completed",
] as const;

export type TimelineKind = (typeof TIMELINE_KINDS)[number];

export type TimelineEvent = {
  /** Stable across fetches: `${kind}:${sourceId}` (reminder completions append the analyte). */
  id: string;
  kind: TimelineKind;
  title: string;
  /** YYYY-MM-DD the event belongs to in the patient's history, or null when unknown. */
  effectiveDay: string | null;
  /** ISO instant the record was created/updated in the app, when known. */
  recordedAt: string | null;
  undated: boolean;
  source: {
    type: string;
    id: string;
    reportId?: string | null;
    labId?: string | null;
  };
  detail?: Record<string, unknown>;
};

type SortTuple = { g: 0 | 1; e: number; r: number; i: string };

function effMs(event: TimelineEvent): number {
  return event.effectiveDay ? Date.parse(`${event.effectiveDay}T00:00:00.000Z`) : 0;
}

function recMs(event: TimelineEvent): number {
  return event.recordedAt ? Date.parse(event.recordedAt) : 0;
}

function tupleOf(event: TimelineEvent): SortTuple {
  return {
    g: event.effectiveDay ? 0 : 1,
    e: effMs(event),
    r: recMs(event),
    i: event.id,
  };
}

/** Negative when `a` sorts before `b` in feed order (newest first). */
export function compareTimelineTuples(a: SortTuple, b: SortTuple): number {
  if (a.g !== b.g) return a.g - b.g;
  if (a.e !== b.e) return b.e - a.e;
  if (a.r !== b.r) return b.r - a.r;
  return b.i.localeCompare(a.i);
}

export function sortTimelineEvents(events: TimelineEvent[]): TimelineEvent[] {
  return [...events].sort((a, b) => compareTimelineTuples(tupleOf(a), tupleOf(b)));
}

export function encodeTimelineCursor(event: TimelineEvent): string {
  return Buffer.from(JSON.stringify(tupleOf(event)), "utf8").toString("base64url");
}

export function decodeTimelineCursor(raw: string): SortTuple | null {
  try {
    const parsed = JSON.parse(Buffer.from(raw, "base64url").toString("utf8")) as Record<
      string,
      unknown
    >;
    const { g, e, r, i } = parsed;
    if (g !== 0 && g !== 1) return null;
    if (typeof e !== "number" || !Number.isFinite(e)) return null;
    if (typeof r !== "number" || !Number.isFinite(r)) return null;
    if (typeof i !== "string" || !i || i.length > 200) return null;
    return { g, e, r, i };
  } catch {
    return null;
  }
}

/**
 * Keyset page over an already-sorted feed. The cursor pins the last
 * emitted tuple, so pages are exact-once even when events share a
 * day or an instant.
 */
export function paginateTimeline(
  sortedEvents: TimelineEvent[],
  cursor: SortTuple | null,
  limit: number,
): { page: TimelineEvent[]; nextCursor: string | null; hasMore: boolean } {
  const rest = cursor
    ? sortedEvents.filter((event) => compareTimelineTuples(tupleOf(event), cursor) > 0)
    : sortedEvents;
  const page = rest.slice(0, limit);
  const hasMore = rest.length > limit;
  const last = page[page.length - 1];
  return {
    page,
    nextCursor: hasMore && last ? encodeTimelineCursor(last) : null,
    hasMore,
  };
}
