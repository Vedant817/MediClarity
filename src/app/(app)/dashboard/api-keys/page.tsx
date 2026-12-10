"use client";

import { FormEvent, useCallback, useEffect, useState } from "react";
import { Copy, KeyRound, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

type KeyRecord = {
  _id: string;
  name: string;
  prefix: string;
  quota: number;
  monthlyUsage: number;
  usageMonth: string;
  lastUsedAt?: string;
};

export default function ApiKeysPage() {
  const [keys, setKeys] = useState<KeyRecord[]>([]);
  const [name, setName] = useState("");
  const [createdKey, setCreatedKey] = useState("");
  const [error, setError] = useState("");

  const refresh = useCallback(async () => {
    const response = await fetch("/api/api-keys");
    const data = await response.json();
    if (response.ok) setKeys(data.keys);
    else setError(data.error || "API keys could not be loaded");
  }, []);
  useEffect(() => {
    void refresh();
  }, [refresh]);

  async function create(event: FormEvent) {
    event.preventDefault();
    setError("");
    setCreatedKey("");
    const response = await fetch("/api/api-keys", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name }),
    });
    const data = await response.json();
    if (!response.ok) {
      setError(data.error);
      return;
    }
    setCreatedKey(data.key);
    setName("");
    await refresh();
  }

  async function revoke(id: string) {
    const response = await fetch(`/api/api-keys?id=${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
    if (response.ok) await refresh();
  }

  return (
    <main className="mx-auto max-w-5xl space-y-6 p-4 md:p-8">
      <header className="border-l-4 border-brand-teal pl-5">
        <p className="font-mono text-xs uppercase tracking-[0.2em] text-brand-teal">
          Lab Structure API
        </p>
        <h1 className="mt-2 text-3xl font-semibold">API keys and usage</h1>
        <p className="mt-2 text-brand-muted">
          Turn a public report URL into normalized rows and FHIR Observations.
        </p>
      </header>
      {error && (
        <p className="border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800" role="alert">
          {error}
        </p>
      )}
      <form
        onSubmit={create}
        className="flex flex-col gap-3 border border-brand-line bg-white p-5 shadow-sm sm:flex-row"
      >
        <Input
          aria-label="API key name"
          value={name}
          onChange={(event) => setName(event.target.value)}
          placeholder="Production importer"
          required
        />
        <Button className="bg-brand-teal hover:bg-brand-teal-deep">
          <KeyRound className="mr-2 h-4 w-4" aria-hidden="true" />
          Create key
        </Button>
      </form>
      {createdKey && (
        <section className="border border-amber-300 bg-amber-50 p-5" aria-live="polite">
          <p className="font-semibold">Copy this key now. It will not be shown again.</p>
          <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-center">
            <code className="min-w-0 flex-1 overflow-x-auto bg-white p-3 text-xs">
              {createdKey}
            </code>
            <Button
              variant="outline"
              onClick={() => navigator.clipboard.writeText(createdKey)}
              aria-label="Copy new API key"
            >
              <Copy className="h-4 w-4" aria-hidden="true" />
            </Button>
          </div>
        </section>
      )}
      <section className="divide-y border border-brand-line bg-white shadow-sm">
        {keys.map((key) => (
          <article key={key._id} className="flex flex-col gap-4 p-5 sm:flex-row sm:items-center">
            <div className="min-w-0 flex-1">
              <h2 className="font-semibold">{key.name}</h2>
              <p className="break-words font-mono text-xs text-brand-muted">
                {key.prefix}… · {key.monthlyUsage}/{key.quota} requests in {key.usageMonth}
              </p>
            </div>
            <Button variant="outline" onClick={() => revoke(key._id)}>
              <Trash2 className="mr-2 h-4 w-4" aria-hidden="true" />
              Revoke
            </Button>
          </article>
        ))}
        {keys.length === 0 && !error && (
          <p className="p-8 text-center text-brand-muted">No active API keys.</p>
        )}
      </section>
      <section className="border border-brand-pine bg-brand-pine p-5 text-brand-cream">
        <p className="font-mono text-xs uppercase tracking-wider text-[#5eead4]">Request</p>
        <pre className="mt-3 overflow-x-auto text-xs leading-6 text-brand-mint">{`curl -X POST https://your-domain/api/v1/structure \\\n  -H "x-api-key: mc_live_…" \\\n  -H "content-type: application/json" \\\n  -d '{"documentUrl":"https://lab.example/report.pdf"}'`}</pre>
      </section>
    </main>
  );
}
