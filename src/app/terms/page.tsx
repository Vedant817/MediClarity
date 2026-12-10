import Link from "next/link";

export default function TermsPage() {
  return (
    <main className="min-h-screen bg-brand-cream px-5 py-12 text-[#102321]">
      <article className="mx-auto max-w-3xl space-y-8 border border-[#102321]/15 bg-white p-6 shadow-sm md:p-10">
        <Link className="font-mono text-sm text-brand-teal-deep underline" href="/">
          ← MediClarity
        </Link>
        <div>
          <p className="font-mono text-xs uppercase tracking-[0.2em] text-brand-teal">
            Terms · launch draft
          </p>
          <h1 className="mt-3 text-4xl font-semibold">Service boundaries</h1>
          <p className="mt-3 text-sm text-brand-muted">
            Last updated 1 September 2026. This draft is an implementation placeholder and requires
            legal review before commercial launch.
          </p>
        </div>
        <section className="space-y-3">
          <h2 className="text-xl font-semibold">Health-information service</h2>
          <p>
            MediClarity structures and explains documents. It is not a doctor, laboratory, emergency
            service, diagnostic device, or prescribing service. Source documents and qualified
            clinicians remain authoritative.
          </p>
        </section>
        <section className="space-y-3">
          <h2 className="text-xl font-semibold">User responsibilities</h2>
          <p>
            Upload only records you are authorized to process, verify extracted values against the
            source report, protect share links and API keys, and seek local emergency services for
            urgent symptoms.
          </p>
        </section>
        <section className="space-y-3">
          <h2 className="text-xl font-semibold">Plans and billing</h2>
          <p>
            Free usage is limited to three saved reports per UTC calendar month. Paid features
            require an active Stripe subscription. Lab usage fees are metered per successfully
            processed report when configured.
          </p>
        </section>
        <section className="space-y-3">
          <h2 className="text-xl font-semibold">No silent clinical substitution</h2>
          <p>
            Alias, unit, and candidate LOINC mappings can be wrong. MediClarity preserves original
            values and does not invent reference intervals when a source lab does not provide them.
          </p>
        </section>
      </article>
    </main>
  );
}
