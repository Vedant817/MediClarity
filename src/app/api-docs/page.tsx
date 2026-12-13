import Link from "next/link";
import { PRODUCT_CATALOG, formatMoney } from "@/config/product";
import AiDisclaimer from "@/components/AiDisclaimer";

export const metadata = {
  title: "Lab API documentation | MediClarity",
  description:
    "Structure lab documents into normalized rows and FHIR Observations via the MediClarity Lab API — sync or async with signed webhooks, sandbox keys, and transparent per-report pricing.",
};

const usageUsd = PRODUCT_CATALOG.lab.prices.USD?.usage;
const usageInr = PRODUCT_CATALOG.lab.prices.INR?.usage;

export default function ApiDocsPage() {
  return (
    <main className="mx-auto max-w-4xl space-y-8 px-5 py-12 md:py-16">
      <header>
        <p className="font-mono text-xs uppercase tracking-[0.2em] text-brand-teal">Lab API</p>
        <h1 className="mt-3 text-4xl font-semibold tracking-tight">
          Turn lab documents into structured data
        </h1>
        <p className="mt-3 max-w-2xl text-brand-muted">
          Send a document URL, receive normalized lab rows with the printed range and source
          provenance preserved, plus FHIR Observation resources and a plain-language summary. Full
          machine-readable spec:{" "}
          <Link className="underline" href="/api/v1/openapi.json">
            /api/v1/openapi.json
          </Link>
          .
        </p>
      </header>

      <section className="space-y-3">
        <h2 className="text-xl font-semibold">Authentication &amp; sandbox</h2>
        <p className="leading-7 text-brand-ink-soft">
          Pass your key as the <code className="rounded bg-muted px-1">x-api-key</code> header. Live
          keys (<code className="rounded bg-muted px-1">mc_live_…</code>) are metered per processed
          report. Sandbox keys (<code className="rounded bg-muted px-1">mc_sandbox_…</code>) return
          deterministic synthetic results with <code>synthetic: true</code> — no OCR or provider
          calls, no metering — so you can build and test integrations first.
        </p>
      </section>

      <section className="space-y-3">
        <h2 className="text-xl font-semibold">Endpoints</h2>
        <ul className="list-disc space-y-2 pl-5 leading-7 text-brand-ink-soft">
          <li>
            <code>POST /api/v1/structure</code> — synchronous structuring of one public HTTPS
            document URL.
          </li>
          <li>
            <code>POST /api/v1/jobs</code> — queue async structuring. Send an{" "}
            <code>Idempotency-Key</code> header to make retries safe.
          </li>
          <li>
            <code>GET /api/v1/jobs/{"{id}"}</code> — poll job status and result.
          </li>
        </ul>
        <p className="leading-7 text-brand-ink-soft">
          Optional <code>callbackUrl</code> on job creation receives a signed webhook on completion
          or failure: header{" "}
          <code className="rounded bg-muted px-1">
            X-MediClarity-Signature: sha256=&lt;hmac&gt;
          </code>{" "}
          over <code>timestamp.body</code>, using the one-time secret returned at creation.
          Deliveries retry with backoff (3 attempts).
        </p>
      </section>

      <section className="space-y-3">
        <h2 className="text-xl font-semibold">Pricing</h2>
        <p className="leading-7 text-brand-ink-soft">
          Metered per processed report:{" "}
          {usageUsd != null ? `${formatMoney(usageUsd, "USD")} (USD)` : "—"}
          {usageInr != null ? ` / ${formatMoney(usageInr, "INR")} (INR)` : ""}, on top of the Lab
          plan subscription. Sandbox keys are free and unmetered. Rate limits and monthly quotas are
          enforced per key; exceeded budgets return coded 429 responses.
        </p>
      </section>

      <section className="space-y-3">
        <h2 className="text-xl font-semibold">Shape of the data</h2>
        <p className="leading-7 text-brand-ink-soft">
          Each lab row carries the printed test name and unit, the normalized value, the range
          exactly as printed on the document (never invented), the original printed row for
          provenance, and curated LOINC/local coding with its mapping provenance. Candidate mappings
          require validation before clinical use.
        </p>
      </section>
      <AiDisclaimer variant="reports" className="text-xs text-brand-muted" />
    </main>
  );
}
