import Link from "next/link";
import { ACCURACY_CAVEATS, ACCURACY_FIGURES } from "@/lib/accuracy-data";
import AiDisclaimer from "@/components/AiDisclaimer";

export const metadata = {
  title: "Accuracy & benchmarks | MediClarity",
  description:
    "Measured extraction, retrieval, safety and performance numbers behind MediClarity — every figure traced to a committed benchmark artifact.",
};

// Public accuracy page (Goal 7/7): figures come from
// src/lib/accuracy-data.ts, which is test-synced to the measured docs.
export default function AccuracyPage() {
  return (
    <main className="mx-auto max-w-4xl space-y-8 px-5 py-12 md:py-16">
      <header>
        <p className="font-mono text-xs uppercase tracking-[0.2em] text-brand-teal">
          Measured, not marketed
        </p>
        <h1 className="mt-3 text-4xl font-semibold tracking-tight">Accuracy &amp; benchmarks</h1>
        <p className="mt-3 max-w-2xl text-brand-muted">
          Every number below comes from a reproducible benchmark committed in this repository
          (synthetic fixtures only — no real patient documents). Where we miss our own targets, we
          say so.
        </p>
      </header>

      <section className="overflow-x-auto rounded-md border border-brand-line bg-card">
        <table className="w-full min-w-[640px] text-left text-sm">
          <thead className="bg-muted text-xs uppercase text-brand-muted">
            <tr>
              <th className="px-4 py-3">Area</th>
              <th className="px-4 py-3">Metric</th>
              <th className="px-4 py-3">Measured</th>
              <th className="px-4 py-3">Basis</th>
            </tr>
          </thead>
          <tbody>
            {ACCURACY_FIGURES.map((fig) => (
              <tr key={`${fig.area}-${fig.metric}`} className="border-t border-brand-line">
                <td className="px-4 py-3 font-medium">{fig.area}</td>
                <td className="px-4 py-3">{fig.metric}</td>
                <td className="px-4 py-3 font-mono">{fig.value}</td>
                <td className="px-4 py-3 text-brand-muted">
                  {fig.basis} <span className="whitespace-nowrap text-xs">({fig.source})</span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section className="space-y-2 rounded-md border border-amber-300 bg-amber-50 p-5 text-sm">
        <h2 className="font-semibold">Honest gaps</h2>
        <ul className="list-disc space-y-1 pl-5 text-amber-950">
          {ACCURACY_CAVEATS.map((caveat) => (
            <li key={caveat}>{caveat}</li>
          ))}
        </ul>
      </section>

      <p className="text-sm text-brand-muted">
        Methodology and full tables live in the repository documentation (
        <Link className="underline" href="/privacy">
          Privacy
        </Link>{" "}
        describes how your data is handled; benchmark scripts are reproducible from the repo).
      </p>
      <AiDisclaimer variant="reports" className="text-xs text-brand-muted" />
    </main>
  );
}
