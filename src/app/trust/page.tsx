// P11 T11.6: public Trust Center. Honest posture only — zero fabricated
// certifications, audits, or BAA claims. Reflects docs/security/DATA_FLOW_POLICY.md.
import type { Metadata } from "next";
import Link from "next/link";
import AiDisclaimer from "@/components/AiDisclaimer";

export const metadata: Metadata = {
  title: "Trust Center | MediClarity",
  description:
    "How MediClarity handles lab documents, encryption, processors, compliance readiness, and security disclosures.",
};

const PROCESSORS = [
  {
    name: "Clerk",
    role: "Authentication & session tokens",
    dataClass: "D1 (identity only, no PHI)",
    status: "Active",
  },
  {
    name: "MongoDB",
    role: "Primary database (tenant-scoped repositories)",
    dataClass: "D2 / D4 / D5",
    status: "Active — field-level encryption rollout in progress (T2.4/T2.5)",
  },
  {
    name: "Self-hosted Gateway (or pre-release Groq)",
    role: "Default LLM inference (private cluster/HTTPS gateway; opt-in Groq with PII scrubbing)",
    dataClass: "D2 / D4",
    status:
      "Gateway default for regulated PHI (HA-016); Groq refused unless both ADR-0045 pre-release opt-in flags are set",
  },
  {
    name: "Cloudinary / S3-compatible store",
    role: "Source report object storage",
    dataClass: "D3 (source PDFs/images)",
    status:
      "Cloudinary transitional (authenticated new uploads; legacy migration HA-018); S3 India-region swap queued (HA-012)",
  },
  {
    name: "Mistral OCR",
    role: "Fallback OCR for scans and photos without a PDF text layer",
    dataClass: "D3",
    status: "Transitional; self-hosted Docling/PaddleOCR adapter scaffolded (T3.10)",
  },
  {
    name: "Cloudflare Workers AI",
    role: "Voice STT/TTS & short-lived session transport",
    dataClass: "D4 (voice session audio & Durable Object SQLite context)",
    status:
      "Transitional; session context snapshot wiped on call end, disconnect, or cap; voice caps & secret rotation enforced (T2.16/T2.17)",
  },
  {
    name: "Stripe / Razorpay",
    role: "Subscription & usage billing",
    dataClass: "D1 (no PHI)",
    status: "Active / test mode pending HA-010",
  },
];

export default function TrustCenterPage() {
  return (
    <main className="mx-auto max-w-4xl px-6 py-12 space-y-10">
      <header className="space-y-3">
        <h1 className="text-3xl font-semibold tracking-tight">Trust Center</h1>
        <p className="text-muted-foreground">
          MediClarity is health-information software that explains lab documents and tracks values
          over time. It is not a diagnostic, prescribing, dosing, or emergency service.
        </p>
        <AiDisclaimer variant="summary" />
      </header>

      <section className="space-y-3">
        <h2 className="text-xl font-semibold">Security &amp; Compliance Posture (Honest Status)</h2>
        <ul className="list-disc pl-6 space-y-2 text-sm leading-relaxed">
          <li>
            <strong>No third-party certifications claimed yet.</strong> MediClarity does{" "}
            <em>not</em> hold a SOC 2 Type I/II attestation, HIPAA audit, ISO 27001 certification,
            or regulatory clearance (CDSCO / FDA). Readiness checklists are maintained as DRAFT
            internal engineering documents pending legal review and independent audits.
          </li>
          <li>
            <strong>Server-derived tenant isolation.</strong> Application routes and actions access
            user records through tenant-scoped repositories (<code>tenantRepos(userId)</code>) with
            an ESLint guard preventing direct model imports.
          </li>
          <li>
            <strong>No invented clinical data.</strong> Missing reference ranges display as not
            provided / <code>unknown</code>. LOINC codes are emitted only from the curated table
            (unmapped analytes keep local codes with provenance).
          </li>
          <li>
            <strong>Hash-chained audit log &amp; DPDP rights.</strong> Account export, report
            retention sweeps, and erasure flows are implemented in code; production WORM backup
            configuration and legal notice sign-off remain tracked human actions.
          </li>
        </ul>
      </section>

      <section className="space-y-3">
        <h2 className="text-xl font-semibold">Sub-processors &amp; Data Classes</h2>
        <div className="overflow-x-auto rounded-lg border">
          <table className="w-full text-left text-sm">
            <thead className="border-b bg-muted/40">
              <tr>
                <th className="px-4 py-2 font-medium">Processor</th>
                <th className="px-4 py-2 font-medium">Role</th>
                <th className="px-4 py-2 font-medium">Data Class</th>
                <th className="px-4 py-2 font-medium">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {PROCESSORS.map((row) => (
                <tr key={row.name}>
                  <td className="px-4 py-2 font-medium">{row.name}</td>
                  <td className="px-4 py-2">{row.role}</td>
                  <td className="px-4 py-2">{row.dataClass}</td>
                  <td className="px-4 py-2 text-muted-foreground">{row.status}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="space-y-2 text-sm">
        <h2 className="text-xl font-semibold">Vulnerability Disclosure</h2>
        <p>
          Security researchers can inspect our{" "}
          <a className="underline" href="/.well-known/security.txt">
            security.txt
          </a>{" "}
          file or reach out via our{" "}
          <Link className="underline" href="/contact">
            contact page
          </Link>
          . Please do not upload real patient documents when testing.
        </p>
        <p>
          Also see our{" "}
          <Link className="underline" href="/privacy">
            Privacy Policy
          </Link>{" "}
          and{" "}
          <Link className="underline" href="/accuracy">
            Accuracy &amp; Methodology
          </Link>
          .
        </p>
      </section>
    </main>
  );
}
