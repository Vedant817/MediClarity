import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { LAB_TESTS, labTestBySlug } from "@/lib/lab-tests";
import AiDisclaimer from "@/components/AiDisclaimer";

export function generateStaticParams() {
  return LAB_TESTS.map((t) => ({ slug: t.slug }));
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const test = labTestBySlug(slug);
  if (!test) return { title: "Lab test not found | MediClarity" };
  return {
    title: `${test.name} — what it measures | MediClarity`,
    description: `${test.measures} Commonly printed units: ${test.commonlyPrintedUnits.join(", ")}. Educational only — your ranges come from your own report.`,
  };
}

export default async function LabTestPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const test = labTestBySlug(slug);
  if (!test) notFound();
  const others = LAB_TESTS.filter((t) => t.slug !== slug).slice(0, 3);
  return (
    <main className="mx-auto max-w-3xl space-y-8 px-5 py-12 md:py-16">
      <header>
        <p className="font-mono text-xs uppercase tracking-[0.2em] text-brand-teal">
          Lab test explainer
        </p>
        <h1 className="mt-3 text-4xl font-semibold tracking-tight">{test.name}</h1>
      </header>
      <section className="space-y-3">
        <h2 className="text-xl font-semibold">What it measures</h2>
        <p className="leading-7 text-brand-ink-soft">{test.measures}</p>
      </section>
      <section className="space-y-3">
        <h2 className="text-xl font-semibold">Units your lab may print</h2>
        <ul className="list-disc space-y-1 pl-5 text-brand-ink-soft">
          {test.commonlyPrintedUnits.map((unit) => (
            <li key={unit}>{unit}</li>
          ))}
        </ul>
        <p className="text-brand-ink-soft">
          Different labs print different units. MediClarity converts values for trend charts where a
          known conversion exists, and always keeps the unit from your report attached to the
          original result.
        </p>
      </section>
      <section className="space-y-3">
        <h2 className="text-xl font-semibold">Why it is repeated</h2>
        <p className="leading-7 text-brand-ink-soft">{test.whyRepeated}</p>
      </section>
      <section className="rounded-md border border-brand-line bg-card p-5">
        <h2 className="font-semibold">Track your own {test.shortName} over time</h2>
        <p className="mt-2 text-sm text-brand-muted">
          Upload your report and MediClarity will extract the result with the range your lab
          printed, link it to its source, and chart it against your earlier reports.
        </p>
        <div className="mt-3 flex flex-wrap gap-3">
          <Link
            href="/signup"
            className="rounded bg-brand-teal px-4 py-2 text-sm font-semibold text-white hover:bg-brand-teal-deep"
          >
            Upload a report
          </Link>
          <Link href="/sample" className="rounded border border-brand-line px-4 py-2 text-sm">
            See a sample first
          </Link>
        </div>
      </section>
      <nav aria-label="Other lab tests" className="text-sm">
        <p className="font-medium">Other explainers:</p>
        <ul className="mt-2 flex flex-wrap gap-2">
          {others.map((t) => (
            <li key={t.slug}>
              <Link
                href={`/lab-tests/${t.slug}`}
                className="rounded border border-brand-line px-3 py-1 hover:border-brand-teal"
              >
                {t.shortName}
              </Link>
            </li>
          ))}
        </ul>
      </nav>
      <AiDisclaimer variant="reports" className="text-xs text-brand-muted" />
    </main>
  );
}
