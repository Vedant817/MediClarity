"use client";

import { useCallback, useEffect, useState } from "react";
import { BellRing, Mail } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

type Bundle = { id: string; label: string };
type Reminder = {
  id: string;
  bundleId: string;
  intervalMonths: number;
  enabled: boolean;
  lastReportDay: string | null;
  nextDueDay: string | null;
  analytesDetail?: Array<{
    analyte: string;
    lastReportDay: string | null;
    nextDueDay: string | null;
    due: boolean;
    snoozedUntil: string | null;
  }>;
};
type Payload = {
  reminders: Reminder[];
  previews?: Array<{ bundleId: string; lastReportDay: string }>;
  bundles: Bundle[];
  intervals: number[];
  emailEnabled?: boolean;
};

function formatDay(day: string | null): string {
  if (!day) return "no report yet";
  return new Date(`${day}T00:00:00.000Z`).toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
}

function Row({
  bundle,
  reminder,
  previewDay,
  intervals,
  onSaved,
}: {
  bundle: Bundle;
  reminder: Reminder | undefined;
  previewDay?: string | null;
  intervals: number[];
  onSaved: () => void;
}) {
  const [enabled, setEnabled] = useState(reminder?.enabled ?? false);
  const [intervalMonths, setIntervalMonths] = useState(String(reminder?.intervalMonths ?? 6));
  const [status, setStatus] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setEnabled(reminder?.enabled ?? false);
    setIntervalMonths(String(reminder?.intervalMonths ?? 6));
  }, [reminder?.enabled, reminder?.intervalMonths]);

  async function save(
    nextEnabled: boolean,
    nextInterval: string,
    prevEnabled: boolean,
    prevInterval: string,
  ) {
    setSaving(true);
    setStatus("");
    try {
      const response = await fetch("/api/reminders", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          bundleId: bundle.id,
          intervalMonths: Number(nextInterval),
          enabled: nextEnabled,
        }),
      });
      if (!response.ok) {
        setEnabled(prevEnabled);
        setIntervalMonths(prevInterval);
        setStatus("Could not save");
        return;
      }
      setStatus("Saved");
      onSaved();
    } catch {
      setEnabled(prevEnabled);
      setIntervalMonths(prevInterval);
      setStatus("Could not save — check your connection");
    } finally {
      setSaving(false);
    }
  }

  async function act(analyte: string, action: "complete" | "snooze" | "skip") {
    if (!reminder || saving) return;
    setSaving(true);
    setStatus("");
    try {
      const response = await fetch("/api/reminders/actions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: reminder.id,
          analyte,
          action,
          ...(action === "snooze" ? { snoozeDays: 30 } : {}),
        }),
      });
      if (!response.ok) throw new Error("failed");
      setStatus("Saved");
      onSaved();
    } catch {
      setStatus("Could not save — check your connection");
    } finally {
      setSaving(false);
    }
  }

  return (
    <li className="flex flex-wrap items-center gap-x-6 gap-y-3 py-4">
      <label className="flex w-44 items-center gap-2 text-sm font-medium">
        <input
          type="checkbox"
          checked={enabled}
          disabled={saving}
          onChange={(event) => {
            const prevEnabled = enabled;
            const prevInterval = intervalMonths;
            const nextEnabled = event.target.checked;
            setEnabled(nextEnabled);
            void save(nextEnabled, intervalMonths, prevEnabled, prevInterval);
          }}
          className="h-4 w-4 accent-teal-700 disabled:opacity-50"
        />
        {bundle.label}
      </label>
      <Select
        value={intervalMonths}
        disabled={saving}
        onValueChange={(value) => {
          const prevEnabled = enabled;
          const prevInterval = intervalMonths;
          setIntervalMonths(value);
          void save(enabled, value, prevEnabled, prevInterval);
        }}
      >
        <SelectTrigger className="w-40" aria-label={`${bundle.label} retest interval`}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {intervals.map((months) => (
            <SelectItem key={months} value={String(months)}>
              every {months} months
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <span className="text-xs text-brand-muted">
        {reminder?.nextDueDay
          ? `next due ${formatDay(reminder.nextDueDay)} (last report ${formatDay(reminder.lastReportDay)})`
          : previewDay
            ? `Last matching report ${formatDay(previewDay)} — turn on to start reminders`
            : "Will start after your first matching report"}
      </span>
      <span className="ml-auto text-xs text-brand-muted" role="status">
        {saving ? "Saving…" : status}
      </span>
      {reminder && (reminder.analytesDetail ?? []).length > 0 && (
        <div className="w-full space-y-1">
          {(reminder.analytesDetail ?? []).map((detail) => (
            <div
              key={detail.analyte}
              className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs"
            >
              <span className="font-medium">{detail.analyte}</span>
              <span className="text-brand-muted">
                {detail.nextDueDay
                  ? detail.snoozedUntil
                    ? `snoozed until ${formatDay(detail.snoozedUntil)}`
                    : `next due ${formatDay(detail.nextDueDay)}`
                  : "no matching report yet"}
              </span>
              {detail.due && (
                <>
                  <button
                    type="button"
                    disabled={saving}
                    className="font-medium text-brand-teal hover:underline disabled:opacity-50"
                    onClick={() => void act(detail.analyte, "complete")}
                  >
                    Mark done today
                  </button>
                  <button
                    type="button"
                    disabled={saving}
                    className="text-brand-muted hover:underline disabled:opacity-50"
                    onClick={() => void act(detail.analyte, "snooze")}
                  >
                    Snooze 30d
                  </button>
                  <button
                    type="button"
                    disabled={saving}
                    className="text-brand-muted hover:underline disabled:opacity-50"
                    onClick={() => void act(detail.analyte, "skip")}
                  >
                    Skip this time
                  </button>
                </>
              )}
            </div>
          ))}
        </div>
      )}
    </li>
  );
}

export default function RemindersPage() {
  const [data, setData] = useState<Payload | null>(null);
  const [loadError, setLoadError] = useState("");

  const load = useCallback(async (signal?: AbortSignal) => {
    try {
      const response = await fetch("/api/reminders", { signal });
      if (!response.ok) throw new Error("Reminders could not be loaded.");
      setData((await response.json()) as Payload);
      setLoadError("");
    } catch (reason) {
      if ((reason as { name?: string })?.name === "AbortError") return;
      setLoadError(reason instanceof Error ? reason.message : "Reminders could not be loaded.");
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  return (
    <main className="min-w-0 flex-1 overflow-y-auto p-4 md:p-8">
      <div className="mx-auto max-w-4xl space-y-6">
        <header className="border-l-4 border-brand-teal pl-5">
          <h1 className="flex items-center gap-2 text-2xl font-bold">
            <BellRing className="h-6 w-6 text-brand-teal" /> Retest reminders
          </h1>
          <p className="mt-1 text-sm text-brand-muted">
            Choose how often you want a reminder to retest. These are reminders you set; your doctor
            can advise how often to retest.{" "}
            <a href="/api/reminders/calendar.ics" className="font-medium text-brand-teal underline">
              Download calendar file
            </a>
          </p>
        </header>

        {loadError && (
          <div
            className="flex flex-wrap items-center gap-3 rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-700"
            role="alert"
          >
            <span>{loadError}</span>
            <Button variant="outline" size="sm" className="ml-auto" onClick={() => void load()}>
              Try again
            </Button>
          </div>
        )}

        <Card>
          <CardHeader>
            <CardTitle>Your reminders</CardTitle>
            <CardDescription>
              A reminder becomes due after the interval has passed since your newest matching
              report. Uploading a new report starts the interval again.
            </CardDescription>
          </CardHeader>
          <CardContent>
            {!data ? (
              <div className="h-32 animate-pulse rounded-lg bg-muted" />
            ) : (
              <>
                <ul className="divide-y">
                  {data.bundles.map((bundle) => (
                    <Row
                      key={bundle.id}
                      bundle={bundle}
                      reminder={data.reminders.find((item) => item.bundleId === bundle.id)}
                      previewDay={
                        data.previews?.find((item) => item.bundleId === bundle.id)?.lastReportDay ??
                        null
                      }
                      intervals={data.intervals}
                      onSaved={load}
                    />
                  ))}
                </ul>
                <p className="mt-4 flex items-start gap-2 border-t pt-4 text-xs text-brand-muted">
                  <Mail className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>
                    When a reminder is due we email the address on your MediClarity account. The
                    email never includes your results or test names; it links back to your trends.
                    You can unsubscribe from any reminder email.
                    {data.emailEnabled === false &&
                      " Email sending is not enabled on this deployment yet, so your reminder is saved but no email goes out."}
                  </span>
                </p>
              </>
            )}
          </CardContent>
        </Card>

        <p className="text-xs text-brand-muted">
          MediClarity is information only and not medical advice. For urgent symptoms contact your
          doctor or emergency services (112 in India).
        </p>
      </div>
    </main>
  );
}
