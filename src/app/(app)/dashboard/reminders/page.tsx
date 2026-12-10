"use client";

import { useEffect, useState } from "react";
import { BellRing, Mail } from "lucide-react";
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
};
type Payload = {
  reminders: Reminder[];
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
  intervals,
  onSaved,
}: {
  bundle: Bundle;
  reminder: Reminder | undefined;
  intervals: number[];
  onSaved: () => void;
}) {
  const [enabled, setEnabled] = useState(reminder?.enabled ?? false);
  const [interval, setInterval] = useState(String(reminder?.intervalMonths ?? 6));
  const [status, setStatus] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setEnabled(reminder?.enabled ?? false);
    setInterval(String(reminder?.intervalMonths ?? 6));
  }, [reminder?.enabled, reminder?.intervalMonths]);

  async function save(nextEnabled = enabled, nextInterval = interval) {
    setSaving(true);
    setStatus("");
    const response = await fetch("/api/reminders", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        bundleId: bundle.id,
        intervalMonths: Number(nextInterval),
        enabled: nextEnabled,
      }),
    });
    setSaving(false);
    setStatus(response.ok ? "Saved" : "Could not save");
    if (response.ok) onSaved();
  }

  return (
    <li className="flex flex-wrap items-center gap-x-6 gap-y-3 py-4">
      <label className="flex w-44 items-center gap-2 text-sm font-medium">
        <input
          type="checkbox"
          checked={enabled}
          onChange={(event) => {
            setEnabled(event.target.checked);
            void save(event.target.checked, interval);
          }}
          className="h-4 w-4 accent-teal-700"
        />
        {bundle.label}
      </label>
      <Select
        value={interval}
        onValueChange={(value) => {
          setInterval(value);
          void save(enabled, value);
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
          : "Will start after your first matching report"}
      </span>
      <span className="ml-auto text-xs text-brand-muted" role="status">
        {saving ? "Saving…" : status}
      </span>
    </li>
  );
}

export default function RemindersPage() {
  const [data, setData] = useState<Payload | null>(null);
  const [error, setError] = useState("");

  const load = () =>
    fetch("/api/reminders")
      .then(async (response) => {
        if (!response.ok) throw new Error("Reminders could not be loaded.");
        setData(await response.json());
        setError("");
      })
      .catch((reason: Error) => setError(reason.message));

  useEffect(() => {
    void load();
  }, []);

  return (
    <main className="min-w-0 flex-1 overflow-y-auto p-4 md:p-8">
      <div className="mx-auto max-w-4xl space-y-6">
        <header className="border-l-4 border-brand-teal pl-5">
          <h1 className="flex items-center gap-2 text-2xl font-bold">
            <BellRing className="h-6 w-6 text-brand-teal" /> Retest reminders
          </h1>
          <p className="mt-1 text-sm text-brand-muted">
            Choose how often you want a reminder to retest. These are reminders you set; your doctor
            can advise how often to retest.
          </p>
        </header>

        {error && (
          <div className="rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-700">
            {error}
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
