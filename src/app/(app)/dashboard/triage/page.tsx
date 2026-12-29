"use client";

import { FormEvent, useState } from "react";
import Link from "next/link";
import { AlertTriangle, ArrowRight, Stethoscope } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

type Result = {
  urgency: "low" | "medium" | "high";
  timeframe: string;
  specialist: string;
  redFlags: string[];
  selfCare: string[];
  disclaimer: string;
};

export default function TriagePage() {
  const [symptoms, setSymptoms] = useState("");
  const [age, setAge] = useState("");
  const [result, setResult] = useState<Result | null>(null);
  const [error, setError] = useState("");
  const [upgradeRequired, setUpgradeRequired] = useState(false);
  const [loading, setLoading] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const cleanedSymptoms = symptoms
      .split(",")
      .map((value) => value.trim())
      .filter(Boolean);
    if (cleanedSymptoms.length === 0) {
      setError("Enter at least one symptom before checking care urgency.");
      return;
    }
    setLoading(true);
    setError("");
    setUpgradeRequired(false);
    setResult(null);
    try {
      const response = await fetch("/api/triage", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          symptoms: cleanedSymptoms,
          age: age ? Number(age) : undefined,
        }),
      });
      const payload = ((await response.json().catch(() => ({}))) ?? {}) as Partial<Result> & {
        error?: string;
        status?: string;
      };
      if (
        payload.urgency &&
        payload.timeframe &&
        payload.specialist &&
        payload.redFlags &&
        payload.selfCare &&
        payload.disclaimer
      ) {
        setResult(payload as Result);
        if (!response.ok)
          setError(
            "The AI service is unavailable. Showing conservative emergency guidance from the safety rules.",
          );
      } else if (!response.ok) {
        if (response.status === 402) setUpgradeRequired(true);
        setError(payload.error || "Care direction is temporarily unavailable.");
      }
    } catch {
      setError(
        "Care direction could not be reached. If symptoms are severe, sudden, or worsening, contact local emergency services.",
      );
    } finally {
      setLoading(false);
    }
  }

  return (
    <main className="mx-auto max-w-4xl space-y-6 p-4 md:p-8">
      <header className="border-l-4 border-brand-teal pl-5">
        <p className="font-mono text-xs uppercase tracking-[0.2em] text-brand-teal">
          Care direction
        </p>
        <h1 className="mt-2 text-3xl font-semibold text-brand-pine">
          Where should I take these findings?
        </h1>
        <p className="mt-2 text-brand-muted">
          Describe symptoms in plain language. This directs care; it does not diagnose.
        </p>
      </header>

      <form onSubmit={submit} className="space-y-4 border border-brand-line bg-card p-6 shadow-sm">
        <label className="block text-sm font-medium">
          Symptoms, separated by commas
          <Input
            value={symptoms}
            onChange={(event) => setSymptoms(event.target.value)}
            placeholder="chest pain, shortness of breath"
            className="mt-2"
            required
          />
        </label>
        <label className="block text-sm font-medium">
          Age (optional)
          <Input
            value={age}
            onChange={(event) => setAge(event.target.value)}
            type="number"
            min="0"
            max="120"
            className="mt-2 max-w-40"
          />
        </label>
        <Button disabled={loading} className="bg-brand-teal hover:bg-brand-teal-deep">
          {loading ? "Checking…" : "Check care urgency"}
        </Button>
      </form>

      {error && (
        <div
          className="flex flex-wrap items-center gap-3 border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950"
          role="alert"
        >
          <span>{error}</span>
          {upgradeRequired && (
            <Link href="/pricing" className="ml-auto font-semibold text-brand-teal underline">
              Compare plans
            </Link>
          )}
        </div>
      )}

      {result && (
        <section
          className={`border-l-4 bg-card p-6 shadow-sm ${result.urgency === "high" ? "border-rose-600" : result.urgency === "medium" ? "border-amber-500" : "border-brand-teal"}`}
        >
          <div className="flex items-center gap-3">
            <AlertTriangle className="h-5 w-5" />
            <span className="font-mono text-sm uppercase">{result.urgency} urgency</span>
          </div>
          <h2 className="mt-4 text-2xl font-semibold">{result.timeframe}</h2>
          <p className="mt-2 flex items-center gap-2 text-brand-ink-soft">
            <Stethoscope className="h-4 w-4" /> {result.specialist}
          </p>
          {result.redFlags.length > 0 && (
            <div className="mt-5">
              <p className="text-xs font-semibold uppercase tracking-wider text-brand-muted">
                Red flags to watch for
              </p>
              <ul className="mt-2 list-disc space-y-2 pl-5 text-sm text-brand-ink-soft">
                {result.redFlags.map((flag, index) => (
                  <li key={`${flag}-${index}`}>{flag}</li>
                ))}
              </ul>
            </div>
          )}
          {result.selfCare.length > 0 && (
            <div className="mt-5">
              <p className="text-xs font-semibold uppercase tracking-wider text-brand-muted">
                While waiting for care
              </p>
              <ul className="mt-2 list-disc space-y-2 pl-5 text-sm text-brand-ink-soft">
                {result.selfCare.map((item, index) => (
                  <li key={`${item}-${index}`}>{item}</li>
                ))}
              </ul>
            </div>
          )}
          <Link
            href="/dashboard/appointments"
            className="mt-6 inline-flex items-center gap-2 text-sm font-semibold text-brand-teal"
          >
            View appointments <ArrowRight className="h-4 w-4" />
          </Link>
          <p className="mt-6 border-t pt-4 text-xs text-brand-muted">{result.disclaimer}</p>
        </section>
      )}
    </main>
  );
}
