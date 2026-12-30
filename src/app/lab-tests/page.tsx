import Link from "next/link";
import { LAB_TESTS } from "@/lib/lab-tests";
import AiDisclaimer from "@/components/AiDisclaimer";

export const metadata = {
  title: "Common lab tests explained | MediClarity",
  description:
    "Plain-language explainers for HbA1c, TSH, lipid profile, CBC, vitamins D and B12, and liver/kidney panels — and how to track your own results over time.",
};

export default function LabTestsIndexPage() {
  return (
    <main className="mx-auto max-w-4xl space-y-8 px-5 py-12 md:py-16">
      <header>
        <p className="font-mono text-xs uppercase tracking-[0.2em] text-brand-teal">
          Lab test explainers
        </p>
        <h1 className="mt-3 text-4xl font-semibold tracking-tight">
          The tests India repeats most — explained
        </h1>
        <p className="mt-3 max-w-2xl text-brand-muted">
          What each test measures, the units Indian labs commonly print, and why the test is
          repeated. Your own ranges always come from your report — never from a website.
        </p>
      </header>
      <ul className="grid gap-4 sm:grid-cols-2">
        {LAB_TESTS.map((test) => (
          <li key={test.slug}>
            <Link
              href={`/lab-tests/${test.slug}`}
              className="block rounded-md border border-brand-line bg-card p-5 hover:border-brand-teal"
            >
              <h2 className="font-semibold">{test.name}</h2>
              <p className="mt-2 line-clamp-3 text-sm text-brand-muted">{test.measures}</p>
              <p className="mt-3 text-xs text-brand-muted">
                Commonly printed units: {test.commonlyPrintedUnits.join(", ")}
              </p>
            </Link>
          </li>
        ))}
      </ul>
      <AiDisclaimer variant="reports" className="text-xs text-brand-muted" />
    </main>
  );
}
