"use client";

import { FormEvent, useCallback, useEffect, useState } from "react";
import { Copy, KeyRound, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

type KeyRecord = {
  _id: string;
  name: string;
  prefix: string;
  quota: number;
  monthlyUsage: number;
  usageMonth: string;
  sandbox?: boolean;
  lastUsedAt?: string;
};

type UsageSummary = {
  activeKeys: number;
  maxKeys: number;
  totalMonthlyUsage: number;
  totalQuota: number;
  remainingQuota: number;
  requestsPerMinute: number;
};

type JobRecord = {
  _id: string;
  status: "queued" | "processing" | "completed" | "failed";
  sandbox?: boolean;
  sourceLab?: string;
  callbackAttempts: number;
  errorCode?: string;
  createdAt: string;
  completedAt?: string;
};

const JOB_STATUS_CLASSES: Record<JobRecord["status"], string> = {
  queued: "border-brand-line bg-brand-paper text-brand-ink-soft",
  processing: "border-sky-200 bg-sky-50 text-sky-900",
  completed: "border-emerald-200 bg-emerald-50 text-emerald-900",
  failed: "border-rose-200 bg-rose-50 text-rose-900",
};

export default function ApiKeysPage() {
  const [keys, setKeys] = useState<KeyRecord[]>([]);
  const [summary, setSummary] = useState<UsageSummary | null>(null);
  const [recentJobs, setRecentJobs] = useState<JobRecord[]>([]);
  const [name, setName] = useState("");
  const [createdKey, setCreatedKey] = useState("");
  const [copyStatus, setCopyStatus] = useState("");
  const [creating, setCreating] = useState(false);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [createError, setCreateError] = useState("");
  const [planRequired, setPlanRequired] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const response = await fetch("/api/api-keys");
      const data = await response.json().catch(() => ({}));
      if (response.ok) {
        setKeys(data.keys ?? []);
        setSummary(data.summary ?? null);
        setRecentJobs(data.recentJobs ?? []);
        setError("");
        setPlanRequired(false);
      } else {
        // 402 means the account has no Lab API plan (GET and POST agree):
        // remember it so Create is disabled/annotated instead of silently
        // failing on every click (Wave-2 tester).
        if (response.status === 402) setPlanRequired(true);
        setError(data.error || "API keys could not be loaded");
      }
    } catch {
      setError("Could not load API keys. Check your connection and try again.");
    }
  }, []);
  useEffect(() => {
    void refresh();
  }, [refresh]);

  async function create(event: FormEvent) {
    event.preventDefault();
    if (creating || planRequired) return;
    setCreating(true);
    setError("");
    setCreateError("");
    setCreatedKey("");
    setCopyStatus("");
    try {
      const response = await fetch("/api/api-keys", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        const message = data.error || "Could not create API key";
        // Inline (under the form) + toast: the shared top alert alone read
        // as "nothing happened" when the click was at the form (402 case).
        setCreateError(message);
        if (response.status === 402) setPlanRequired(true);
        toast.error("Could not create API key", { description: message });
        return;
      }
      setCreatedKey(data.key);
      setName("");
      await refresh();
    } catch {
      const message = "Could not create API key. Check your connection and try again.";
      setCreateError(message);
      toast.error("Could not create API key", { description: message });
    } finally {
      setCreating(false);
    }
  }

  async function revoke(key: KeyRecord) {
    if (revokingId) return;
    if (
      typeof window !== "undefined" &&
      !window.confirm(
        `Revoke API key "${key.name}"? Any integration using it will stop immediately.`,
      )
    ) {
      return;
    }
    setRevokingId(key._id);
    setError("");
    try {
      const response = await fetch(`/api/api-keys?id=${encodeURIComponent(key._id)}`, {
        method: "DELETE",
      });
      if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        setError(data.error || "Could not revoke API key");
        return;
      }
      await refresh();
    } catch {
      setError("Could not revoke API key. Check your connection and try again.");
    } finally {
      setRevokingId(null);
    }
  }

  const usagePercent =
    summary && summary.totalQuota > 0
      ? Math.min(100, Math.round((summary.totalMonthlyUsage / summary.totalQuota) * 100))
      : 0;

  return (
    <main className="mx-auto max-w-5xl space-y-6 p-4 md:p-8">
      <header className="border-l-4 border-brand-teal pl-5">
        <p className="font-mono text-xs uppercase tracking-[0.2em] text-brand-teal">
          Lab Structure API
        </p>
        <h1 className="mt-2 text-3xl font-semibold">Developer dashboard</h1>
        <p className="mt-2 text-brand-muted">
          Manage API keys, monitor monthly quota usage, and inspect recent async job statuses.
        </p>
      </header>
      {error && (
        <p className="border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800" role="alert">
          {error}
        </p>
      )}
      {summary && (
        <section className="grid gap-4 sm:grid-cols-3" aria-label="API usage summary">
          <article className="border border-brand-line bg-card p-5 shadow-sm">
            <p className="font-mono text-xs uppercase tracking-wider text-brand-muted">
              Active keys
            </p>
            <p className="mt-2 text-2xl font-semibold text-brand-pine">
              {summary.activeKeys} / {summary.maxKeys}
            </p>
          </article>
          <article className="border border-brand-line bg-card p-5 shadow-sm">
            <p className="font-mono text-xs uppercase tracking-wider text-brand-muted">
              Monthly usage
            </p>
            <p className="mt-2 text-2xl font-semibold text-brand-pine">
              {summary.totalMonthlyUsage} / {summary.totalQuota}
            </p>
            <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-brand-mint">
              <div
                className="h-full bg-brand-teal"
                style={{ width: `${usagePercent}%` }}
                aria-hidden="true"
              />
            </div>
          </article>
          <article className="border border-brand-line bg-card p-5 shadow-sm">
            <p className="font-mono text-xs uppercase tracking-wider text-brand-muted">
              Rate limit
            </p>
            <p className="mt-2 text-2xl font-semibold text-brand-pine">
              {summary.requestsPerMinute} req/min
            </p>
            <p className="mt-1 text-xs text-brand-muted">
              {summary.remainingQuota} remaining this month
            </p>
          </article>
        </section>
      )}
      <form
        onSubmit={create}
        className="flex flex-col gap-3 border border-brand-line bg-card p-5 shadow-sm sm:flex-row"
      >
        <Input
          aria-label="API key name"
          value={name}
          onChange={(event) => setName(event.target.value)}
          placeholder="Production importer"
          required
        />
        <Button
          disabled={creating || planRequired}
          className="bg-brand-teal hover:bg-brand-teal-deep"
        >
          <KeyRound className="mr-2 h-4 w-4" aria-hidden="true" />
          {creating ? "Creating…" : "Create key"}
        </Button>
      </form>
      {planRequired && (
        <p className="text-sm text-brand-muted" role="note">
          Lab API plan required to create API keys.
        </p>
      )}
      {createError && (
        <p className="border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800" role="alert">
          {createError}
        </p>
      )}
      {createdKey && (
        <section className="border border-amber-300 bg-amber-50 p-5" aria-live="polite">
          <p className="font-semibold">Copy this key now. It will not be shown again.</p>
          <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-center">
            <code className="min-w-0 flex-1 overflow-x-auto bg-card p-3 text-xs">{createdKey}</code>
            <Button
              variant="outline"
              onClick={() => {
                navigator.clipboard
                  .writeText(createdKey)
                  .then(() => setCopyStatus("Copied to clipboard."))
                  .catch(() =>
                    setCopyStatus(
                      "Could not copy automatically — select and copy the key manually.",
                    ),
                  );
              }}
              aria-label="Copy new API key"
            >
              <Copy className="h-4 w-4" aria-hidden="true" />
            </Button>
          </div>
          {copyStatus && <p className="mt-2 text-xs text-amber-950">{copyStatus}</p>}
        </section>
      )}
      <section className="divide-y border border-brand-line bg-card shadow-sm">
        {keys.map((key) => (
          <article key={key._id} className="flex flex-col gap-4 p-5 sm:flex-row sm:items-center">
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="font-semibold">{key.name}</h2>
                {key.sandbox && (
                  <span className="rounded-full border border-brand-line bg-brand-paper px-2 py-0.5 font-mono text-[10px] uppercase tracking-wider text-brand-muted">
                    Sandbox
                  </span>
                )}
              </div>
              <p className="break-words font-mono text-xs text-brand-muted">
                {key.prefix}… · {key.monthlyUsage}/{key.quota} requests in {key.usageMonth}
              </p>
            </div>
            <Button
              variant="outline"
              disabled={revokingId !== null}
              onClick={() => void revoke(key)}
            >
              <Trash2 className="mr-2 h-4 w-4" aria-hidden="true" />
              {revokingId === key._id ? "Revoking…" : "Revoke"}
            </Button>
          </article>
        ))}
        {keys.length === 0 && !error && (
          <p className="p-8 text-center text-brand-muted">No active API keys.</p>
        )}
      </section>
      <section
        className="border border-brand-line bg-card shadow-sm"
        aria-labelledby="recent-jobs-heading"
      >
        <div className="border-b border-brand-line px-5 py-3">
          <h2 id="recent-jobs-heading" className="text-sm font-semibold text-brand-pine">
            Recent async jobs
          </h2>
          <p className="text-xs text-brand-muted">
            Status metadata only (last 15 jobs). Document URLs and extracted values are omitted.
          </p>
        </div>
        {recentJobs.length === 0 ? (
          <p className="p-6 text-center text-sm text-brand-muted">No async jobs submitted yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-brand-line bg-brand-paper font-mono uppercase tracking-wider text-brand-muted">
                <tr>
                  <th className="px-4 py-2.5">Status</th>
                  <th className="px-4 py-2.5">Mode</th>
                  <th className="px-4 py-2.5">Source lab</th>
                  <th className="px-4 py-2.5">Callbacks</th>
                  <th className="px-4 py-2.5">Error</th>
                  <th className="px-4 py-2.5">Created</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-brand-line">
                {recentJobs.map((job) => (
                  <tr key={job._id}>
                    <td className="px-4 py-2.5">
                      <span
                        className={`inline-block rounded-full border px-2 py-0.5 font-mono text-[10px] uppercase tracking-wider ${JOB_STATUS_CLASSES[job.status]}`}
                      >
                        {job.status}
                      </span>
                    </td>
                    <td className="px-4 py-2.5 text-brand-ink-soft">
                      {job.sandbox ? "Sandbox" : "Live"}
                    </td>
                    <td className="px-4 py-2.5 text-brand-ink-soft">{job.sourceLab || "—"}</td>
                    <td className="px-4 py-2.5 text-brand-ink-soft">{job.callbackAttempts}</td>
                    <td className="px-4 py-2.5 font-mono text-rose-800">{job.errorCode || "—"}</td>
                    <td className="px-4 py-2.5 text-brand-muted">
                      {new Date(job.createdAt).toLocaleString()}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      <section className="border border-brand-pine bg-brand-pine p-5 text-brand-cream">
        <p className="font-mono text-xs uppercase tracking-wider text-brand-mint">Request</p>
        <pre className="mt-3 overflow-x-auto text-xs leading-6 text-brand-mint">{`curl -X POST https://your-domain/api/v1/structure \\\n  -H "x-api-key: mc_live_…" \\\n  -H "content-type: application/json" \\\n  -d '{"documentUrl":"https://lab.example/report.pdf"}'`}</pre>
      </section>
    </main>
  );
}
