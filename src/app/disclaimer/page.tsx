import Link from "next/link";

export const metadata = { title: "Medical disclaimer | MediClarity" };

export default function DisclaimerPage() {
  return (
    <main className="wash-field min-h-screen bg-brand-cream px-5 py-12 text-brand-pine">
      <article className="mx-auto max-w-3xl space-y-8 border border-brand-line bg-card rounded-[24px] p-6 shadow-sm md:p-10">
        <Link className="font-mono text-sm text-brand-teal-deep underline" href="/">
          ← MediClarity
        </Link>
        <div>
          <p className="font-mono text-xs uppercase tracking-[0.2em] text-brand-teal">
            Medical disclaimer · launch draft
          </p>
          <h1 className="mt-3 text-4xl font-semibold">Information only, never medical advice</h1>
          <p className="mt-3 text-sm text-brand-muted">
            Last updated 13 December 2026. This draft requires legal review before commercial launch
            (see Terms).
          </p>
        </div>
        <section className="space-y-3">
          <h2 className="text-xl font-semibold">What MediClarity does</h2>
          <p>
            MediClarity structures the numbers printed on your laboratory documents, explains them
            in plain language, charts them over time, and prepares summaries you can share with your
            doctor. Every value keeps the reference range printed by your laboratory and a link back
            to its source.
          </p>
        </section>
        <section className="space-y-3">
          <h2 className="text-xl font-semibold">What MediClarity does not do</h2>
          <p>
            MediClarity does not diagnose conditions, prescribe or change medicines, calculate
            doses, triage symptoms, or replace a doctor, laboratory, pharmacy, or emergency service.
            It does not interpret results against ranges from any source other than your own report,
            and it will say when something is not in your record rather than guess.
          </p>
        </section>
        <section className="space-y-3">
          <h2 className="text-xl font-semibold">Emergencies</h2>
          <p>
            If you have severe, sudden, or worsening symptoms, contact your doctor or local
            emergency services immediately — in India, dial 112. Do not wait for an app to tell you
            what to do.
          </p>
        </section>
        <section className="space-y-3">
          <h2 className="text-xl font-semibold">Your responsibility</h2>
          <p>
            Check extracted values against your original report (every value links back to its
            source) and discuss results and medicine decisions with a qualified clinician.
            Photo/scan readings can contain errors; values we flag as read from a photo or scan
            should always be verified against the document.
          </p>
        </section>
      </article>
    </main>
  );
}
