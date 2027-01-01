"use client";

// F05 health timeline (Stage 3): one feed across reports,
// corrections, appointments, visit notes, medicines and reminder
// completions. Effective day (when it happened in your history) and
// recorded day (when it entered the app) are shown separately;
// undated events group last under "No recorded date".

import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { getStoredSubjectProfileId } from "@/lib/active-subject";

type TimelineEvent = {
  id: string;
  kind: string;
  title: string;
  effectiveDay: string | null;
  recordedAt: string | null;
  undated: boolean;
  source: { type: string; id: string; reportId?: string | null; labId?: string | null };
  detail?: Record<string, unknown> | null;
};

const KIND_LABELS: Record<string, string> = {
  report: "Report",
  correction: "Correction",
  appointment: "Appointment",
  consultation_note: "Visit notes",
  medication_confirmed: "Medicine confirmed",
  medication_added: "Medicine added",
  medication_stopped: "Medicine stopped",
  reminder_completed: "Retest done",
};

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

function sourceHref(event: TimelineEvent): string {
  switch (event.kind) {
    case "report":
      return `/dashboard/reports?report=${event.source.reportId ?? event.source.id}`;
    case "correction":
      return `/dashboard/reports?report=${event.source.reportId ?? ""}${event.source.labId ? `&lab=${event.source.labId}` : ""}`;
    case "appointment":
      return "/dashboard/appointments";
    case "consultation_note":
      return "/dashboard/visit-preparation";
    case "medication_confirmed":
    case "medication_added":
    case "medication_stopped":
      return "/dashboard/meds";
    case "reminder_completed":
      return "/dashboard/reminders";
    default:
      return "/dashboard";
  }
}

function formatDay(day: string): string {
  const parsed = new Date(`${day}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime())) return day;
  return parsed.toLocaleDateString("en-IN", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
}

function recordedDay(iso: string): string {
  return new Date(iso).toLocaleDateString("en-IN", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "Asia/Kolkata",
  });
}

export default function TimelinePage() {
  const [disabled, setDisabled] = useState(false);
  const [error, setError] = useState("");
  const [events, setEvents] = useState<TimelineEvent[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [truncated, setTruncated] = useState(false);

  const [types, setTypes] = useState<string[]>([]);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const didInit = useRef(false);

  const fetchPage = useCallback(
    async (
      reset: boolean,
      activeTypes: string[],
      activeFrom: string,
      activeTo: string,
      cursor: string | null,
    ) => {
      setLoading(true);
      setError("");
      try {
        const params = new URLSearchParams();
        const storedProfile = getStoredSubjectProfileId();
        if (storedProfile) params.set("profile", storedProfile);
        if (activeTypes.length > 0) params.set("type", activeTypes.join(","));
        if (activeFrom) params.set("from", activeFrom);
        if (activeTo) params.set("to", activeTo);
        if (!reset && cursor) params.set("cursor", cursor);
        const res = await fetch(`/api/timeline?${params.toString()}`);
        const data = (await res.json().catch(() => ({}))) as {
          events?: TimelineEvent[];
          nextCursor?: string | null;
          hasMore?: boolean;
          coverage?: { totalEvents?: number; truncatedSources?: string[] };
          feature?: string;
          error?: string;
        };
        if (res.status === 404 && data.feature === "healthTimeline") {
          setDisabled(true);
          return;
        }
        if (!res.ok) throw new Error(data.error || "Could not load your timeline.");
        const rows = Array.isArray(data.events) ? data.events : [];
        setEvents((prev) => (reset ? rows : [...prev, ...rows]));
        setNextCursor(data.nextCursor ?? null);
        setHasMore(Boolean(data.hasMore));
        setTotal(data.coverage?.totalEvents ?? rows.length);
        setTruncated((data.coverage?.truncatedSources?.length ?? 0) > 0);
      } catch (reason) {
        setError(reason instanceof Error ? reason.message : "Could not load your timeline.");
      } finally {
        setLoading(false);
      }
    },
    [],
  );

  // Filters live in the URL so back navigation restores them.
  useEffect(() => {
    if (didInit.current) return;
    didInit.current = true;
    const params = new URLSearchParams(window.location.search);
    const initialTypes = (params.get("type") ?? "")
      .split(",")
      .map((t) => t.trim())
      .filter(Boolean);
    const initialFrom = params.get("from") ?? "";
    const initialTo = params.get("to") ?? "";
    setTypes(initialTypes);
    setFrom(initialFrom);
    setTo(initialTo);
    void fetchPage(true, initialTypes, initialFrom, initialTo, null);
  }, [fetchPage]);

  function applyFilters() {
    const params = new URLSearchParams();
    if (types.length > 0) params.set("type", types.join(","));
    if (from) params.set("from", from);
    if (to) params.set("to", to);
    const query = params.toString();
    window.history.replaceState(null, "", query ? `?${query}` : window.location.pathname);
    void fetchPage(true, types, from, to, null);
  }

  if (disabled) {
    return (
      <div className="container mx-auto p-4">
        <h1 className="text-2xl font-bold mb-4">Health timeline</h1>
        <p role="alert" className="text-sm text-brand-muted">
          The health timeline is not enabled yet. Your reports, appointments and trends keep working
          as before.
        </p>
      </div>
    );
  }

  const groups: Array<{ key: string; label: string; items: TimelineEvent[] }> = [];
  for (const event of events) {
    const key = event.effectiveDay ? event.effectiveDay.slice(0, 7) : "undated";
    const existing = groups.find((g) => g.key === key);
    if (existing) {
      existing.items.push(event);
    } else {
      groups.push({
        key,
        label: event.effectiveDay
          ? `${MONTHS[Number(event.effectiveDay.slice(5, 7)) - 1]} ${event.effectiveDay.slice(0, 4)}`
          : "No recorded date",
        items: [event],
      });
    }
  }

  return (
    <div className="container mx-auto max-w-3xl space-y-4 p-4">
      <div>
        <h1 className="text-2xl font-bold">Health timeline</h1>
        <p className="mt-1 text-sm text-brand-muted">
          Your reports, corrections, appointments, visit notes, medicines and retest completions in
          one feed, newest effective date first. Corrections are shown as revisions of a result, not
          as new tests.
        </p>
      </div>

      <section
        aria-label="Timeline filters"
        className="rounded-2xl border border-brand-line bg-card p-4"
      >
        <fieldset>
          <legend className="text-sm font-medium">Event types</legend>
          <div className="mt-2 flex flex-wrap gap-x-4 gap-y-2">
            {Object.entries(KIND_LABELS).map(([kind, label]) => (
              <label key={kind} className="flex items-center gap-1.5 text-sm">
                <input
                  type="checkbox"
                  checked={types.includes(kind)}
                  onChange={(e) =>
                    setTypes((prev) =>
                      e.target.checked ? [...prev, kind] : prev.filter((t) => t !== kind),
                    )
                  }
                  className="h-4 w-4 accent-teal-700"
                />
                {label}
              </label>
            ))}
          </div>
        </fieldset>
        <div className="mt-3 flex flex-wrap items-end gap-2">
          <label className="text-sm">
            From
            <Input
              type="date"
              value={from}
              onChange={(e) => setFrom(e.target.value)}
              className="mt-1"
            />
          </label>
          <label className="text-sm">
            To
            <Input
              type="date"
              value={to}
              onChange={(e) => setTo(e.target.value)}
              className="mt-1"
            />
          </label>
          <Button disabled={loading} onClick={applyFilters}>
            {loading ? "Loading…" : "Show timeline"}
          </Button>
          {(types.length > 0 || from || to) && (
            <Button
              variant="outline"
              disabled={loading}
              onClick={() => {
                setTypes([]);
                setFrom("");
                setTo("");
                window.history.replaceState(null, "", window.location.pathname);
                void fetchPage(true, [], "", "", null);
              }}
            >
              Clear filters
            </Button>
          )}
        </div>
      </section>

      {error && (
        <p role="alert" className="text-sm text-rose-700">
          {error}
        </p>
      )}
      {truncated && (
        <p role="status" className="text-sm text-brand-muted">
          Very old history may be trimmed in this view; your reports themselves are unaffected.
        </p>
      )}

      {!loading && events.length === 0 && !error && (
        <p className="text-sm text-brand-muted">Nothing matches these filters yet.</p>
      )}

      {groups.map((group) => (
        <section key={group.key} aria-label={group.label}>
          <h2 className="mb-2 text-base font-semibold text-brand-muted">{group.label}</h2>
          <ol className="space-y-2">
            {group.items.map((event) => {
              const recDay = event.recordedAt ? recordedDay(event.recordedAt) : null;
              const effDay = event.effectiveDay ? formatDay(event.effectiveDay) : null;
              const showRecorded = recDay && effDay !== recDay;
              return (
                <li key={event.id} className="rounded-xl border border-brand-line bg-card p-3">
                  <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                    <a
                      href={sourceHref(event)}
                      className="font-medium text-brand-teal hover:underline"
                    >
                      {event.title}
                    </a>
                    <span className="rounded-full border border-brand-line px-2 py-0.5 text-[11px] text-brand-muted">
                      {KIND_LABELS[event.kind] ?? event.kind}
                    </span>
                  </div>
                  <p className="mt-1 text-xs text-brand-muted">
                    {effDay ? effDay : "No recorded date"}
                    {showRecorded ? ` · recorded ${recDay}` : ""}
                    {event.kind === "report" &&
                    typeof event.detail?.correctionCount === "number" &&
                    (event.detail.correctionCount as number) > 0
                      ? ` · includes ${event.detail.correctionCount} correction${(event.detail.correctionCount as number) === 1 ? "" : "s"}`
                      : ""}
                    {event.kind === "appointment" && typeof event.detail?.status === "string"
                      ? ` · ${String(event.detail.status)}`
                      : ""}
                  </p>
                </li>
              );
            })}
          </ol>
        </section>
      ))}

      <p className="text-xs text-brand-muted">{total} events</p>
      {hasMore && (
        <Button
          variant="outline"
          disabled={loading}
          onClick={() => void fetchPage(false, types, from, to, nextCursor)}
        >
          {loading ? "Loading…" : "Load older events"}
        </Button>
      )}
    </div>
  );
}
