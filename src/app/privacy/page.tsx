import Link from "next/link";

export default function PrivacyPage() {
  return (
    <main className="wash-field min-h-screen bg-brand-cream px-5 py-12 text-brand-pine">
      <article className="mx-auto max-w-3xl space-y-8 border border-brand-line bg-card rounded-[24px] p-6 shadow-sm md:p-10">
        <Link className="font-mono text-sm text-brand-teal-deep underline" href="/">
          ← MediClarity
        </Link>
        <div>
          <p className="font-mono text-xs uppercase tracking-[0.2em] text-brand-teal">
            Privacy notice · launch draft
          </p>
          <h1 className="mt-3 text-4xl font-semibold">How report data is handled</h1>
          <p className="mt-3 text-sm text-brand-muted">
            Last updated 28 December 2026. Have qualified counsel review this notice for every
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
            (Cloudinary by default, or an S3-compatible store such as MinIO/S3 when configured — the
            S3 path is the intended production configuration); Mistral for OCR (bytes uploaded
            directly to its OCR files endpoint when needed); Groq for hosted open-weight generation
            when explicitly enabled (self-hosted models remain the default; limited pre-release mode
            requires both opt-in flags and automatically strips direct identifiers like emails,
            phone numbers, Aadhaar, ABHA, and PAN before sending — see ADR-0045); MongoDB for
            persistence; Stripe and Razorpay for payments; and Cloudflare Workers AI for voice-agent
            inference, speech recognition, and session processing. Usage analytics go to PostHog
            (pseudonymized, allowlisted events only — never health content), error reports to our
            Sentry-compatible tracker (scrubbed of health content), and transactional email via
            Resend. Spoken responses use the speech-synthesis voice provided by the patient&apos;s
            browser or operating system. A self-hosted gateway deployment can keep text generation
            within customer-controlled infrastructure, but the other processors remain unless
            separately replaced.
          </p>
        </section>
        <section className="space-y-3">
          <h2 className="text-xl font-semibold">Voice sessions</h2>
          <p>
            Voice processing starts only after you press the start button. During a session,
            microphone audio is transcribed and relevant account health records are supplied to the
            voice assistant as a bounded snapshot stored in the session&apos;s Cloudflare Durable
            Object. MediClarity wipes that snapshot when a call ends, disconnects, or hits its
            session limit, and completed conversation turns remain bounded in the Durable Object
            (trimmed to the most recent 500 messages by the voice runtime, with no automatic
            time-based expiry yet) until removed by an operator — account deletion in the main app
            does not reach into Durable Objects, so orphaned transcripts from ended or crashed
            sessions can outlive deletion until operator cleanup removes them. Raw microphone audio
            is not intentionally stored by MediClarity application code.
          </p>
        </section>
        <section className="space-y-3">
          <h2 className="text-xl font-semibold">Your rights and controls</h2>
          <p>
            In Settings → Privacy &amp; your data you can: review or withdraw optional consents
            (current policy version 2026-12-13.v1; every grant and withdrawal is recorded with its
            version and timestamped in a tamper-evident audit log). Withdrawing AI-processing
            consent stops new AI processing of your documents; withdrawing analytics consent stops
            usage events. Download a machine-readable export (JSON) of your reports (up to 1,000 per
            export — contact us for larger archives), results, corrections, conversations,
            medications, billing profile, invoices, credits, settings, consents and access-log
            entries (API-key hashes are never exported); choose how long reports are kept
            (indefinitely, or auto-deleted after 3, 6, 12 or 24 months by the retention sweep); and
            permanently delete your account. Deletion also cancels any paid subscription with the
            payment provider.
          </p>
          <p>
            Account deletion removes your sign-in identity, every stored report file, results,
            conversations, shares, billing profile, invoices, credits, API job results, feedback
            messages and settings, and cancels any paid subscription. Access-log entries for your
            account are removed and replaced by pseudonymous tombstone records (keyed by a one-way
            hash, not your user id, including the erased chain&apos;s head hash when deletion
            completes cleanly) so the fact — but not the identity — of the erasure stays provable.
            If any part of a deletion fails, it is reported to you and remains retryable by our
            operators; exports and deletions are themselves audit-logged.
          </p>
        </section>
        <section className="space-y-3">
          <h2 className="text-xl font-semibold">Sharing and retention</h2>
          <p>
            Users can create revocable, expiring links. Access is logged. Database TTL removes
            expired share grants and abandoned upload sessions (24 hours). Reports are kept until
            you delete them, your retention period expires, or your account is deleted — whichever
            comes first. Voice-session data follows the Durable Object retention described above.
          </p>
        </section>
        <section className="space-y-3">
          <h2 className="text-xl font-semibold">How files and logs are protected</h2>
          <p>
            Report files are stored privately. On the S3-compatible storage path they are served
            through short-lived signed URLs; on the transitional Cloudinary path the in-app source
            view streams the file through your authenticated session instead of exposing the vendor
            URL to the browser. Application logs, analytics events and error reports are designed to
            exclude health content — identifiers in access logs are hashed. Transport is encrypted
            (TLS) everywhere. Encryption at rest depends on the production storage/database
            configuration in use: provider-side encryption must be enabled and verified by the
            operator.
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
