"use client";

// F10 health tasks (Stage 3): derived action items from your own
// records, reconciled on every load. Safety items (lab-marked
// critical results) are visually distinct and cannot be dismissed.

import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { formatDisplayDay } from "@/lib/language-access";
import { getStoredSubjectProfileId } from "@/lib/active-subject";

type Task = {
  id: string;
  kind: string;
  status: string;
  safetyCritical: boolean;
  title: string;
  reason: string;
  sourceType: string;
  sourceId: string;
  reportId: string | null;
  labId: string | null;
  dueDay: string | null;
  snoozedUntilDay: string | null;
  resolution: string | null;
};

const BUCKETS = [
  { key: "today", label: "Today" },
  { key: "upcoming", label: "Upcoming" },
  { key: "needs-review", label: "Needs review" },
  { key: "snoozed", label: "Snoozed" },
  { key: "completed", label: "Completed" },
  { key: "dismissed", label: "Dismissed" },
  { key: "all", label: "All" },
] as const;

function sourceHref(task: Task): { href: string; label: string } {
  switch (task.sourceType) {
    case "lab":
      return {
        href: `/dashboard/reports?report=${task.reportId ?? ""}${task.labId ? `&lab=${task.labId}` : ""}`,
        label: "Open the result in its report",
      };
    case "report":
      return {
        href: `/dashboard/reports?report=${task.reportId ?? task.sourceId}`,
        label: "Open the report",
      };
    case "medication":
      return { href: "/dashboard/meds", label: "Review medicines" };
    case "visitPreparation":
      return { href: "/dashboard/visit-preparation", label: "Open visit preparation" };
    case "reminder":
      return { href: "/dashboard/reminders", label: "Open reminders" };
    case "share":
      return { href: "/dashboard/reports", label: "Review in your reports" };
    default:
      return { href: "/dashboard", label: "Open dashboard" };
  }
}

function formatDay(day: string): string {
  // F11 regional display formatting (display-only; storage stays YYYY-MM-DD).
  return formatDisplayDay(day, "en-IN");
}

export default function TasksPage() {
  const [disabled, setDisabled] = useState(false);
  const [error, setError] = useState("");
  const [tasks, setTasks] = useState<Task[]>([]);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [bucket, setBucket] = useState<string>("today");
  const [loading, setLoading] = useState(false);

  const load = useCallback(async (activeBucket: string) => {
    setLoading(true);
    setError("");
    try {
      const storedProfile = getStoredSubjectProfileId();
      const res = await fetch(
        `/api/tasks?bucket=${activeBucket}${storedProfile ? `&profile=${encodeURIComponent(storedProfile)}` : ""}`,
      );
      const data = (await res.json().catch(() => ({}))) as {
        tasks?: Task[];
        counts?: Record<string, number>;
        feature?: string;
        error?: string;
      };
      if (res.status === 404 && data.feature === "healthTasks") {
        setDisabled(true);
        return;
      }
      if (!res.ok) throw new Error(data.error || "Could not load your tasks.");
      setTasks(data.tasks ?? []);
      setCounts(data.counts ?? {});
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not load your tasks.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load("today");
  }, [load]);

  async function act(task: Task, action: "complete" | "snooze" | "dismiss" | "reopen") {
    setError("");
    try {
      const res = await fetch(`/api/tasks/${task.id}/actions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(data.error || "Could not update that task.");
      await load(bucket);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not update that task.");
    }
  }

  if (disabled) {
    return (
      <div className="container mx-auto p-4">
        <h1 className="text-2xl font-bold mb-4">Health tasks</h1>
        <p role="alert" className="text-sm text-brand-muted">
          Health tasks are not enabled yet. Your reminders, medicines and reports keep working as
          before.
        </p>
      </div>
    );
  }

  return (
    <div className="container mx-auto max-w-3xl space-y-4 p-4">
      <div>
        <h1 className="text-2xl font-bold">Health tasks</h1>
        <p className="mt-1 text-sm text-brand-muted">
          Action items derived from your own records — results to review, medicines to confirm,
          visit follow-ups and expiring shares. They refresh automatically as your records change.
        </p>
      </div>

      <div role="tablist" aria-label="Task lists" className="flex flex-wrap gap-1">
        {BUCKETS.map((option) => (
          <Button
            key={option.key}
            role="tab"
            aria-selected={bucket === option.key}
            size="sm"
            variant={bucket === option.key ? "default" : "outline"}
            onClick={() => {
              setBucket(option.key);
              void load(option.key);
            }}
          >
            {option.label}
            {typeof counts[option.key] === "number" ? ` (${counts[option.key]})` : ""}
          </Button>
        ))}
      </div>

      {error && (
        <p role="alert" className="text-sm text-rose-700">
          {error}
        </p>
      )}

      {loading && <p className="text-sm text-brand-muted">Loading…</p>}

      {!loading && tasks.length === 0 && (
        <p className="text-sm text-brand-muted">No tasks in this list.</p>
      )}

      <ol className="space-y-2">
        {tasks.map((task) => {
          const source = sourceHref(task);
          return (
            <li
              key={task.id}
              className={
                task.safetyCritical
                  ? "rounded-xl border-2 border-rose-400 bg-rose-50 p-3 dark:bg-rose-950/30"
                  : "rounded-xl border border-brand-line bg-card p-3"
              }
            >
              {task.safetyCritical && (
                <p
                  role="alert"
                  className="mb-1 text-xs font-semibold uppercase tracking-wide text-rose-700 dark:text-rose-300"
                >
                  Safety item — review promptly
                </p>
              )}
              <p className="font-medium">{task.title}</p>
              <p className="mt-1 text-sm text-brand-muted">{task.reason}</p>
              <p className="mt-1 text-xs text-brand-muted">
                {task.dueDay ? `Due ${formatDay(task.dueDay)} · ` : ""}
                {task.status === "snoozed" && task.snoozedUntilDay
                  ? `Snoozed until ${formatDay(task.snoozedUntilDay)} · `
                  : ""}
                {task.resolution === "source-resolved"
                  ? "Resolved automatically when its source changed · "
                  : ""}
                <a className="underline" href={source.href}>
                  {source.label}
                </a>
              </p>
              <div className="mt-2 flex flex-wrap gap-2">
                {task.status !== "completed" && (
                  <Button size="sm" onClick={() => void act(task, "complete")}>
                    Mark complete
                  </Button>
                )}
                {(task.status === "open" || task.status === "snoozed") && (
                  <Button size="sm" variant="outline" onClick={() => void act(task, "snooze")}>
                    Snooze 7 days
                  </Button>
                )}
                {task.status === "open" &&
                  (task.safetyCritical ? (
                    <span className="self-center text-xs text-brand-muted">
                      Safety items cannot be dismissed — complete after review.
                    </span>
                  ) : (
                    <Button size="sm" variant="outline" onClick={() => void act(task, "dismiss")}>
                      Dismiss
                    </Button>
                  ))}
                {(task.status === "completed" || task.status === "dismissed") && (
                  <Button size="sm" variant="outline" onClick={() => void act(task, "reopen")}>
                    Reopen
                  </Button>
                )}
              </div>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
