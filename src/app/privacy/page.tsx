import Link from "next/link";

export default function PrivacyPage() {
  return (
    <main className="min-h-screen bg-brand-cream px-5 py-12 text-[#102321]">
      <article className="mx-auto max-w-3xl space-y-8 border border-[#102321]/15 bg-white p-6 shadow-sm md:p-10">
        <Link className="font-mono text-sm text-brand-teal-deep underline" href="/">
          ← MediClarity
        </Link>
        <div>
          <p className="font-mono text-xs uppercase tracking-[0.2em] text-brand-teal">
            Privacy notice · launch draft
          </p>
          <h1 className="mt-3 text-4xl font-semibold">How report data is handled</h1>
          <p className="mt-3 text-sm text-brand-muted">
            Last updated 6 September 2026. Have qualified counsel review this notice for every
            launch region before accepting customers.
          </p>
        </div>
        <section className="space-y-3">
          <h2 className="text-xl font-semibold">Data used</h2>
          <p>
            Account identifiers, uploaded reports, OCR text, structured lab rows, conversations,
            subscription status, share settings, and pseudonymized access-log data are used to
            provide the service.
          </p>
        </section>
        <section className="space-y-3">
          <h2 className="text-xl font-semibold">Current processors</h2>
          <p>
            The hosted application can send data to Clerk for authentication, Cloudinary for
            document storage, Mistral for OCR, Groq for hosted open-weight generation, MongoDB for
            persistence, Stripe for billing, and Cloudflare Workers AI for voice-agent inference,
            speech recognition, and session processing. Spoken responses use the speech-synthesis
            voice provided by the patient&apos;s browser or operating system. An Ollama deployment
            can keep text generation within customer-controlled infrastructure, but the other
            processors remain unless separately replaced.
          </p>
        </section>
        <section className="space-y-3">
          <h2 className="text-xl font-semibold">Voice sessions</h2>
          <p>
            Voice processing starts only after you press the start button. During a session,
            microphone audio is transcribed and relevant account health records are supplied to the
            voice assistant. The bounded record snapshot is removed from the session store when the
            call ends; completed conversation turns can remain in the session&apos;s Cloudflare
            Durable Object until the production retention workflow removes them. Raw microphone
            audio is not intentionally stored by MediClarity application code.
          </p>
        </section>
        <section className="space-y-3">
          <h2 className="text-xl font-semibold">Sharing and retention</h2>
          <p>
            Users can create revocable, expiring links. Access is logged. Database TTL removes
            expired share grants, but source-report, voice-session, and account deletion workflows
            must be configured in the production operating policy.
          </p>
        </section>
        <section className="space-y-3">
          <h2 className="text-xl font-semibold">Claims we do not make</h2>
          <p>
            This code alone does not establish HIPAA, GDPR, DPDP, or regional data-residency
            compliance. Contracts, subprocessors, infrastructure, incident response, deletion
            operations, and legal review are required.
          </p>
        </section>
        <p className="border border-amber-300 bg-amber-50 p-4 text-sm">
          Do not upload emergency information. MediClarity provides health information, not
          diagnosis or emergency care.
        </p>
      </article>
    </main>
  );
}
