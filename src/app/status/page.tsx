import { getSystemStatus } from "@/lib/status";

export const metadata = { title: "Status | MediClarity" };

export const dynamic = "force-dynamic";

// Public status page (Goal 7/7): component states only, no config values.
export default async function StatusPage() {
  const status = await getSystemStatus();
  const rows: Array<[string, string]> = [
    ["Database", status.checks.database ? "Operational" : "Unavailable"],
    ["Document storage", status.checks.storageProvider],
    ["AI provider", status.checks.aiProvider],
    [
      "AI tasks disabled by operator",
      status.checks.aiTasksDisabled.length ? status.checks.aiTasksDisabled.join(", ") : "none",
    ],
  ];
  return (
    <main className="mx-auto max-w-2xl space-y-6 p-6 md:p-10">
      <div>
        <p className="font-mono text-xs uppercase tracking-[0.2em] text-brand-teal">
          System status
        </p>
        <h1 className="mt-2 text-3xl font-semibold">
          {status.status === "ok" ? "All systems operational" : "Degraded service"}
        </h1>
        <p className="mt-2 text-sm text-brand-muted">
          Checked {new Date(status.checkedAt).toLocaleString()}. If AI processing is degraded,
          uploads may be slower or temporarily paused — your saved reports remain available.
        </p>
      </div>
      <section className="divide-y divide-brand-line rounded-md border border-brand-line bg-card">
        {rows.map(([label, value]) => (
          <div key={label} className="flex items-center justify-between px-4 py-3 text-sm">
            <span className="font-medium">{label}</span>
            <span className="text-brand-muted">{value}</span>
          </div>
        ))}
      </section>
    </main>
  );
}
