import Link from "next/link";
import AiDisclaimer from "@/components/AiDisclaimer";

export const metadata = {
  title: "Page not found | MediClarity",
  description: "This page does not exist on MediClarity.",
};

// Branded 404 (Wave-2 tester): an unknown URL previously fell through to the
// bare Next.js default with no branding, disclaimer, or way home.
export default function NotFound() {
  return (
    <main className="mx-auto max-w-2xl space-y-6 px-5 py-16 md:py-24">
      <header>
        <p className="font-mono text-xs uppercase tracking-[0.2em] text-brand-teal">MediClarity</p>
        <h1 className="mt-3 text-4xl font-semibold tracking-tight">Page not found</h1>
        <p className="mt-3 text-brand-muted">
          This page doesn&apos;t exist, or the link may have changed. Nothing is wrong with your
          reports — head back to a working page instead.
        </p>
      </header>
      <nav className="flex flex-wrap gap-3" aria-label="Helpful links">
        <Link
          href="/"
          className="rounded-md bg-brand-teal px-4 py-2 text-sm font-semibold text-white hover:bg-brand-teal-deep"
        >
          Go to MediClarity home
        </Link>
        <Link
          href="/dashboard"
          className="rounded-md border border-brand-line bg-card px-4 py-2 text-sm font-semibold text-brand-pine hover:bg-brand-mint"
        >
          Go to your dashboard
        </Link>
      </nav>
      <AiDisclaimer variant="api" />
    </main>
  );
}
