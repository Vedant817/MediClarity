import Link from "next/link";

export default function PrivacyPage() {
  return (
    <main className="min-h-screen bg-brand-cream px-5 py-12 text-[#102321]">
      <article className="mx-auto max-w-3xl space-y-8 border border-[#102321]/15 bg-card p-6 shadow-sm md:p-10">
        <Link className="font-mono text-sm text-brand-teal-deep underline" href="/">
          ← MediClarity
        </Link>
        <div>
          <p className="font-mono text-xs uppercase tracking-[0.2em] text-brand-teal">
            Privacy notice · launch draft
          </p>
          <h1 className="mt-3 text-4xl font-semibold">How report data is handled</h1>
          <p className="mt-3 text-sm text-brand-muted">
            Last updated 13 December 2026. Have qualified counsel review this notice for every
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
            The hosted application can send data to Clerk for authentication; document storage
            (Cloudinary by default, or an S3-compatible store such as MinIO/S3 when configured);
            Mistral for OCR; Groq for hosted open-weight generation when explicitly enabled (the
            default keeps generation on a self-hosted model); MongoDB for persistence; Stripe and
            Razorpay for payments; and Cloudflare Workers AI for voice-agent inference, speech
            recognition, and session processing. Spoken responses use the speech-synthesis voice
            provided by the patient&apos;s browser or operating system. An Ollama deployment can
            keep text generation within customer-controlled infrastructure, but the other processors
            remain unless separately replaced.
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
          <h2 className="text-xl font-semibold">Your rights and controls</h2>
          <p>
            In Settings → Privacy &amp; your data you can: review or withdraw optional consents
            (current policy version 2026-12-13.v1; every grant and withdrawal is recorded with its
            version and timestamped in a tamper-evident audit log); download a full machine-readable
            export (JSON) of your reports, results, corrections, conversations, settings, consents
            and access-log entries; choose how long reports are kept (indefinitely, or auto-deleted
            after 3, 6, 12 or 24 months by a daily sweep); and permanently delete your account.
          </p>
          <p>
            Account deletion removes your sign-in identity, every stored report file, results,
            conversations, shares and settings. Access-log entries for your account are removed and
            replaced by a single pseudonymous tombstone record (keyed by a one-way hash, not your
            user id) so the fact — but not the identity — of the erasure stays provable. Exports and
            deletions are themselves audit-logged.
          </p>
        </section>
        <section className="space-y-3">
          <h2 className="text-xl font-semibold">Sharing and retention</h2>
          <p>
            Users can create revocable, expiring links. Access is logged. Database TTL removes
            expired share grants and abandoned upload sessions (24 hours). Reports are kept until
            you delete them, your retention period expires, or your account is deleted — whichever
            comes first. Voice-session snapshots are removed when a call ends; completed voice turns
            follow the same retention rules as your other data.
          </p>
        </section>
        <section className="space-y-3">
          <h2 className="text-xl font-semibold">How files and logs are protected</h2>
          <p>
            Report files are stored privately and served through short-lived signed URLs (the in-app
            source view streams the file through your authenticated session). Application logs,
            analytics events and error reports are designed to exclude health content — identifiers
            in access logs are hashed. Transport is encrypted (TLS) everywhere; encryption at rest
            is provided by the storage and database providers in the production configuration in use
            (see the processor list above).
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
