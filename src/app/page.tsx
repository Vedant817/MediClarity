import Link from "next/link";
import HeroCopy from "@/components/HeroCopy";
import LanguageToggle from "@/components/LanguageToggle";
import {
  ArrowRight,
  BookOpen,
  Check,
  CircleDashed,
  FileJson2,
  FileText,
  FlaskConical,
  KeyRound,
  Languages,
  LineChart,
  Menu,
  MessageCircle,
  Pill,
  ScanLine,
  Share2,
  ShieldCheck,
} from "lucide-react";
import { BillingButton } from "@/components/BillingButton";
import { Button } from "@/components/ui/button";
import { getPlanDisplay } from "@/config/pricing-display";

const pipeline = [
  { label: "Source", value: "CBC-report.pdf", note: "original retained", icon: FileText },
  { label: "Extract", value: "10 lab rows", note: "source-linked", icon: ScanLine },
  { label: "Normalize", value: "HGB → Hemoglobin", note: "LOINC 718-7", icon: FileJson2 },
  {
    label: "Use",
    value: "Understand · track · share",
    note: "one health timeline",
    icon: LineChart,
  },
];

const productLayers = [
  {
    title: "Understand one report",
    description:
      "Turn a PDF or phone photo into typed lab rows with a plain-language summary, and keep the original attached as provenance.",
    icon: FileJson2,
  },
  {
    title: "Track values over time",
    description:
      "Retest in a few months and see each value on one timeline across labs, units, and dates.",
    icon: LineChart,
  },
  {
    title: "Share with your doctor",
    description:
      "Send a clean, time-limited summary or a printable doctor packet; every view and share is recorded in the access log.",
    icon: Share2,
  },
  {
    title: "For labs: the same pipeline by API",
    description:
      "Labs and clinics send a document and receive normalized rows plus standards-ready observations.",
    icon: FlaskConical,
  },
];

type FeatureTier = "free" | "pro" | "lab";

const tierBadge: Record<FeatureTier, { label: string; className: string }> = {
  free: { label: "Included free", className: "border-brand-teal/40 text-brand-teal" },
  pro: { label: "Pro", className: "border-brand-pine/40 bg-brand-pine text-brand-cream" },
  lab: { label: "Lab plan", className: "border-brand-teal bg-brand-teal text-white" },
};

type Feature = { title: string; description: string; icon: typeof FileText; tier: FeatureTier };

const featureGroups: { kicker: string; heading: string; blurb: string; features: Feature[] }[] = [
  {
    kicker: "Your record",
    heading: "One report in. A timeline out.",
    blurb:
      "Every extracted value stays linked to its source document, so you can check where a number came from at any point.",
    features: [
      {
        title: "Structured lab results",
        description:
          "Uploads become typed rows—test, value, unit, reference range, flag—mapped to standard LOINC codes.",
        icon: FileJson2,
        tier: "free",
      },
      {
        title: "Lab trends",
        description:
          "Watch HbA1c, TSH, LDL, creatinine, or vitamin D across reports and labs, with the range your lab printed kept alongside each result.",
        icon: LineChart,
        tier: "pro",
      },
      {
        title: "Record chat",
        description:
          "Ask questions answered only from your own reports and labs—with honest “not in your record” answers, never guesses.",
        icon: MessageCircle,
        tier: "free",
      },
      {
        title: "Translation + read-aloud",
        description:
          "Patient-friendly summaries in 7 languages, with speech playback for low-literacy access.",
        icon: Languages,
        tier: "free",
      },
    ],
  },
  {
    kicker: "Between visits",
    heading: "Keep the context for your next appointment.",
    blurb:
      "What you are taking and what changed, gathered from your own reports and ready to discuss with your doctor.",
    features: [
      {
        title: "Medications",
        description:
          "Medicines pulled from your reports plus your own entries, linked to their source report, with label-text interaction flags that are not a complete interaction check.",
        icon: Pill,
        tier: "pro",
      },
      {
        title: "Learn",
        description: "Short, simple-language explainers generated from your own abnormal results.",
        icon: BookOpen,
        tier: "pro",
      },
    ],
  },
  {
    kicker: "Share & build",
    heading: "Take the record to your doctor—or your product.",
    blurb:
      "Messaging-first sharing for families, and the same structuring pipeline as an API for labs.",
    features: [
      {
        title: "Share without an EHR",
        description:
          "Expiring links a doctor can open incognito, shareable over WhatsApp—plus a printable doctor summary, FHIR export, and an access log of every view.",
        icon: Share2,
        tier: "pro",
      },
      {
        title: "Lab API + white-label",
        description:
          "Send a document, get normalized lab rows plus FHIR observations over one keyed endpoint. Brand the portal as your lab.",
        icon: KeyRound,
        tier: "lab",
      },
    ],
  },
];

const plans = getPlanDisplay();

const navLinks = [
  { href: "#product", label: "Product" },
  { href: "#features", label: "Features" },
  { href: "/accuracy", label: "Accuracy" },
  { href: "/lab-tests", label: "Lab tests" },
  { href: "#pricing", label: "Pricing" },
  { href: "#boundaries", label: "Boundaries" },
];

const boundaries = [
  "Diagnose a condition",
  "Prescribe, dose, or change medicines",
  "Triage symptoms or dispatch emergency care",
  "Replace your doctor or an appointment",
];

export default function Home() {
  return (
    <div className="min-h-screen bg-brand-cream text-brand-pine selection:bg-brand-teal/25">
      <a
        href="#main-content"
        className="sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[60] focus:not-sr-only focus:rounded-md focus:bg-card focus:px-4 focus:py-2 focus:font-semibold focus:text-brand-pine focus:shadow-lg"
      >
        Skip to main content
      </a>
      <header className="sticky top-0 z-50 border-b border-brand-pine/15 bg-brand-cream/95 backdrop-blur">
        <div className="mx-auto flex h-16 max-w-7xl items-center justify-between px-5 lg:px-8">
          <Link
            href="/"
            className="flex items-center gap-2 py-1.5 font-semibold tracking-tight"
            aria-label="MediClarity home"
          >
            <span className="grid size-8 place-items-center rounded-full bg-brand-teal text-brand-cream">
              <ScanLine className="size-4" aria-hidden="true" />
            </span>
            MediClarity
          </Link>
          <nav className="hidden items-center gap-7 text-sm md:flex" aria-label="Main navigation">
            {navLinks.map((link) => (
              <Link key={link.href} href={link.href} className="hover:text-brand-teal">
                {link.label}
              </Link>
            ))}
          </nav>
          <details className="group relative md:hidden">
            <summary
              className="flex size-11 cursor-pointer list-none items-center justify-center rounded-md border border-brand-pine/20 [&::-webkit-details-marker]:hidden"
              aria-label="Open menu"
            >
              <Menu className="size-4" aria-hidden="true" />
            </summary>
            <nav
              className="absolute right-0 top-11 z-50 grid w-44 gap-1 rounded-2xl border border-brand-pine/15 bg-brand-cream p-2 text-sm shadow-xl"
              aria-label="Mobile navigation"
            >
              {navLinks.map((link) => (
                <Link
                  key={link.href}
                  href={link.href}
                  className="rounded-md px-3 py-3 hover:bg-brand-mint"
                >
                  {link.label}
                </Link>
              ))}
            </nav>
          </details>
          <div className="flex items-center gap-2">
            <LanguageToggle />
            <Button variant="ghost" asChild className="min-h-11 md:min-h-9">
              <Link href="/login">Log in</Link>
            </Button>
            <Button
              asChild
              className="min-h-11 bg-brand-pine text-brand-cream hover:bg-brand-teal md:min-h-9"
            >
              <Link href="/signup">
                <span className="sm:hidden">Upload</span>
                <span className="hidden sm:inline">Upload a report</span>
                <ArrowRight className="hidden sm:block" aria-hidden="true" />
              </Link>
            </Button>
          </div>
        </div>
      </header>

      <main id="main-content">
        <section className="border-b border-brand-pine/15">
          <div className="mx-auto grid max-w-7xl gap-12 px-5 py-16 lg:grid-cols-[1.05fr_.95fr] lg:px-8 lg:py-24">
            <div className="self-center">
              <HeroCopy />
              <div className="mt-8 flex flex-col gap-3 sm:flex-row">
                <Button
                  size="lg"
                  asChild
                  className="bg-brand-teal text-white hover:bg-brand-teal-deep"
                >
                  <Link href="/signup">
                    Start with 3 free reports <ArrowRight aria-hidden="true" />
                  </Link>
                </Button>
                <Button
                  size="lg"
                  variant="outline"
                  asChild
                  className="border-brand-pine/30 bg-transparent"
                >
                  <Link href="#product">See how it works</Link>
                </Button>
                <Button
                  size="lg"
                  variant="ghost"
                  asChild
                  className="text-brand-teal hover:bg-brand-mint"
                >
                  <Link href="/sample">See a sample report first</Link>
                </Button>
              </div>
              <dl className="mt-8 flex flex-wrap gap-x-8 gap-y-3">
                {[
                  ["3", "free reports each month"],
                  ["Pro", "trends and sharing"],
                  ["LOINC", "standard codes on lab rows"],
                  ["Source", "range printed by your lab"],
                ].map(([value, label]) => (
                  <div key={label} className="flex items-baseline gap-2">
                    <dt className="order-2 max-w-28 text-xs leading-4 text-brand-muted">{label}</dt>
                    <dd className="order-1 text-2xl font-semibold tracking-tight text-brand-pine">
                      {value}
                    </dd>
                  </div>
                ))}
              </dl>
              <div className="mt-7 flex max-w-xl items-start gap-3 border-l-2 border-brand-teal pl-4 text-sm leading-6 text-brand-muted">
                <ShieldCheck
                  className="mt-0.5 size-4 shrink-0 text-brand-teal"
                  aria-hidden="true"
                />
                <p>
                  For information only, not medical advice or diagnosis. Always discuss results and
                  urgent symptoms with a qualified clinician.
                </p>
              </div>
            </div>

            <div className="self-center overflow-hidden rounded-2xl border border-brand-pine/20 bg-brand-surface shadow-[12px_12px_0_var(--color-brand-shadow)]">
              <div className="flex items-center justify-between border-b border-brand-pine/15 px-5 py-4 font-mono text-xs uppercase tracking-widest">
                <span>Result provenance</span>
                <span className="text-brand-teal">Traceable pipeline</span>
              </div>
              <div className="divide-y divide-brand-pine/10">
                {pipeline.map((item, index) => (
                  <div
                    key={item.label}
                    className="grid grid-cols-[2.5rem_1fr_auto] items-center gap-3 px-5 py-5"
                  >
                    <span className="grid size-10 place-items-center rounded-full border border-brand-teal/30 bg-brand-mint text-brand-teal">
                      <item.icon className="size-5" aria-hidden="true" />
                    </span>
                    <div>
                      <p className="font-mono text-xs uppercase tracking-wider text-brand-muted">
                        {index + 1}. {item.label}
                      </p>
                      <p className="font-semibold">{item.value}</p>
                    </div>
                    <span className="hidden rounded-full bg-brand-cream px-3 py-1 font-mono text-xs text-brand-muted sm:block">
                      {item.note}
                    </span>
                  </div>
                ))}
              </div>
              <div className="grid grid-cols-3 border-t border-brand-pine/15 bg-brand-pine px-5 py-4 text-brand-cream">
                <div>
                  <p className="font-mono text-xs uppercase text-brand-mint">Test</p>
                  <p className="text-sm">Hemoglobin</p>
                </div>
                <div>
                  <p className="font-mono text-xs uppercase text-brand-mint">Value</p>
                  <p className="text-sm">13.2 g/dL</p>
                </div>
                <div>
                  <p className="font-mono text-xs uppercase text-brand-mint">Flag</p>
                  <p className="text-sm text-brand-mint">Source range</p>
                </div>
              </div>
            </div>
          </div>
        </section>

        <section id="product" className="mx-auto max-w-7xl px-5 py-20 lg:px-8">
          <div className="grid gap-8 lg:grid-cols-[.7fr_1.3fr]">
            <div>
              <p className="font-mono text-xs font-semibold uppercase tracking-[0.2em] text-brand-teal">
                The chronic-care wedge
              </p>
              <h2 className="mt-4 text-4xl font-semibold tracking-tight">
                Built for the report you get every few months.
              </h2>
              <p className="mt-5 leading-7 text-brand-muted">
                Diabetes, thyroid, lipids, kidney, vitamin D: the same tests come back. MediClarity
                keeps each result readable, comparable, and ready to share.
              </p>
            </div>
            <div className="grid gap-px overflow-hidden rounded-2xl border border-brand-pine/15 bg-brand-pine/15 sm:grid-cols-2">
              {productLayers.map((feature) => (
                <article key={feature.title} className="bg-brand-surface p-7">
                  <feature.icon className="size-6 text-brand-teal" aria-hidden="true" />
                  <h3 className="mt-8 text-xl font-semibold">{feature.title}</h3>
                  <p className="mt-3 text-sm leading-6 text-brand-muted">{feature.description}</p>
                </article>
              ))}
            </div>
          </div>
        </section>

        <section id="features" className="mx-auto max-w-7xl scroll-mt-20 px-5 py-20 lg:px-8">
          <div className="max-w-2xl">
            <p className="font-mono text-xs font-semibold uppercase tracking-[0.2em] text-brand-teal">
              Features
            </p>
            <h2 className="mt-4 text-4xl font-semibold tracking-tight">
              Understand it once. Follow it for years.
            </h2>
            <p className="mt-4 leading-7 text-brand-muted">
              Badges show which plan each capability needs. Start free; upgrade when your record
              grows.
            </p>
          </div>
          <div className="mt-12 space-y-14">
            {featureGroups.map((group) => (
              <div key={group.kicker}>
                <div className="max-w-2xl">
                  <p className="font-mono text-xs font-semibold uppercase tracking-[0.2em] text-brand-teal">
                    {group.kicker}
                  </p>
                  <h3 className="mt-2 text-2xl font-semibold tracking-tight">{group.heading}</h3>
                  <p className="mt-2 text-sm leading-6 text-brand-muted">{group.blurb}</p>
                </div>
                <div
                  className={`mt-6 grid gap-5 sm:grid-cols-2 ${group.features.length === 2 ? "lg:grid-cols-2" : "lg:grid-cols-3"}`}
                >
                  {group.features.map((feature) => (
                    <article
                      key={feature.title}
                      className="flex flex-col rounded-2xl border border-brand-pine/15 bg-brand-surface p-7 shadow-[4px_4px_0_rgba(16,44,42,0.06)]"
                    >
                      <div className="flex items-start justify-between gap-3">
                        <feature.icon
                          className="size-6 shrink-0 text-brand-teal"
                          aria-hidden="true"
                        />
                        <span
                          className={`rounded-full border px-2.5 py-0.5 font-mono text-xs font-semibold uppercase tracking-wider ${tierBadge[feature.tier].className}`}
                        >
                          {tierBadge[feature.tier].label}
                        </span>
                      </div>
                      <h4 className="mt-6 text-lg font-semibold">{feature.title}</h4>
                      <p className="mt-2 flex-1 text-sm leading-6 text-brand-muted">
                        {feature.description}
                      </p>
                    </article>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </section>

        <section className="border-y border-brand-pine/15 bg-brand-mint">
          <div className="mx-auto grid max-w-7xl gap-10 px-5 py-16 lg:grid-cols-3 lg:px-8">
            <div>
              <p className="font-mono text-xs uppercase tracking-widest text-brand-teal-deep">
                Provenance over black boxes
              </p>
              <h3 className="mt-3 text-2xl font-semibold">
                Every result links back to its source document.
              </h3>
              <p className="mt-3 text-sm leading-6 text-brand-ink-soft">
                Summaries, lab rows, and trend points all carry their report, date, and range—so a
                doctor can verify, not just trust.
              </p>
            </div>
            <div>
              <p className="font-mono text-xs uppercase tracking-widest text-brand-teal-deep">
                Cross-lab, cross-border by design
              </p>
              <h3 className="mt-3 text-2xl font-semibold">
                Aliases, units, and ranges normalized to LOINC-coded rows.
              </h3>
              <p className="mt-3 text-sm leading-6 text-brand-ink-soft">
                Results from different labs and countries share one timeline, each plotted against
                its own source reference range.
              </p>
            </div>
            <div>
              <p className="font-mono text-xs uppercase tracking-widest text-brand-teal-deep">
                Messaging-first sharing
              </p>
              <h3 className="mt-3 text-2xl font-semibold">
                Expiring links that work over WhatsApp—with an audit trail.
              </h3>
              <p className="mt-3 text-sm leading-6 text-brand-ink-soft">
                No EHR login needed for family or a doctor. Open-weight models keep the pipeline
                portable toward private deployment.
              </p>
            </div>
          </div>
        </section>

        <section id="pricing" className="mx-auto max-w-7xl px-5 py-20 lg:px-8">
          <div className="max-w-2xl">
            <p className="font-mono text-xs font-semibold uppercase tracking-[0.2em] text-brand-teal">
              Launch pricing
            </p>
            <h2 className="mt-4 text-4xl font-semibold tracking-tight">
              Start free. Go Pro when you want the timeline.
            </h2>
            <p className="mt-4 text-brand-muted">
              Free covers an occasional report. Pro keeps the record going with trends and sharing.
              Recurring plans are managed through Stripe; usage billing for the Lab API begins when
              API access is enabled.
            </p>
          </div>
          <div className="mt-10 grid gap-5 lg:grid-cols-3">
            {plans.map((plan) => (
              <article
                key={plan.name}
                className={`flex flex-col rounded-2xl border p-7 ${plan.name === "Pro" ? "border-brand-teal bg-brand-surface shadow-[7px_7px_0_#0b766e]" : "border-brand-pine/20 bg-brand-surface"}`}
              >
                <p className="font-mono text-xs uppercase tracking-widest text-brand-teal">
                  {plan.name}
                </p>
                <div className="mt-5 flex items-end gap-2">
                  <span className="text-5xl font-semibold tracking-tight">{plan.price}</span>
                  <span className="pb-1 text-sm text-brand-muted">{plan.suffix}</span>
                </div>
                <p className="mt-4 text-sm text-brand-muted">{plan.description}</p>
                <ul className="my-7 flex-1 space-y-3">
                  {plan.features.map((feature) => (
                    <li key={feature} className="flex gap-2 text-sm">
                      <Check
                        className="mt-0.5 size-4 shrink-0 text-brand-teal"
                        aria-hidden="true"
                      />
                      {feature}
                    </li>
                  ))}
                </ul>
                {plan.action === "free" ? (
                  <Button
                    asChild
                    variant="outline"
                    className="min-h-11 w-full border-brand-pine/30 md:min-h-9"
                  >
                    <Link href="/signup">Create free account</Link>
                  </Button>
                ) : (
                  <BillingButton plan={plan.action} className="min-h-11 md:min-h-9">
                    Choose {plan.name}
                  </BillingButton>
                )}
              </article>
            ))}
          </div>
        </section>

        <section
          id="boundaries"
          className="border-y border-brand-pine/15 bg-brand-pine text-brand-cream"
        >
          <div className="mx-auto grid max-w-7xl gap-10 px-5 py-16 lg:grid-cols-[.8fr_1.2fr] lg:px-8">
            <div>
              <p className="font-mono text-xs font-semibold uppercase tracking-[0.2em] text-brand-mint">
                Deliberate boundaries
              </p>
              <h2 className="mt-4 text-4xl font-semibold tracking-tight">
                Useful now. Clear about the limits.
              </h2>
              <p className="mt-5 max-w-lg leading-7 text-brand-mint">
                MediClarity explains documents and tracks values. It does not diagnose, treat,
                prescribe, dose, triage symptoms, or replace emergency services. For urgent
                symptoms, contact your doctor or emergency services (112 in India).
              </p>
            </div>
            <div>
              <p className="mb-4 font-mono text-xs uppercase tracking-widest text-brand-mint">
                What MediClarity is not
              </p>
              <div className="grid gap-3 sm:grid-cols-2">
                {boundaries.map((item) => (
                  <div
                    key={item}
                    className="flex items-center gap-3 rounded-lg border border-brand-cream/15 px-4 py-3 text-sm"
                  >
                    <CircleDashed className="size-4 text-brand-mint" aria-hidden="true" />
                    {item}
                  </div>
                ))}
              </div>
            </div>
          </div>
        </section>

        <section className="mx-auto max-w-7xl px-5 py-20 lg:px-8">
          <div className="rounded-2xl bg-brand-teal p-8 text-brand-cream md:flex md:items-end md:justify-between md:p-12">
            <div className="max-w-2xl">
              <p className="font-mono text-xs font-semibold uppercase tracking-widest text-[#eef6f3]">
                Start with the source
              </p>
              <h2 className="mt-4 text-4xl font-semibold tracking-tight">
                Bring the report you already have.
              </h2>
              <p className="mt-4 leading-7 text-brand-cream">
                Upload a PDF or photo. Keep the original beside every explanation and structured
                result.
              </p>
            </div>
            <Button
              size="lg"
              asChild
              className="mt-7 bg-brand-cream text-brand-pine hover:bg-card md:mt-0"
            >
              <Link href="/signup">
                Upload a report <ArrowRight aria-hidden="true" />
              </Link>
            </Button>
          </div>
        </section>
      </main>
      <footer className="border-t border-brand-pine/15">
        <div className="mx-auto flex max-w-7xl flex-col gap-4 px-5 py-8 text-sm text-brand-muted sm:flex-row sm:items-center sm:justify-between lg:px-8">
          <p>© {new Date().getFullYear()} MediClarity. Information only, not medical advice.</p>
          <div className="flex gap-5">
            <Link href="/privacy" className="inline-block px-1 py-3 hover:text-brand-teal">
              Privacy
            </Link>
            <Link href="/terms" className="inline-block px-1 py-3 hover:text-brand-teal">
              Terms
            </Link>
            <Link href="/disclaimer" className="inline-block px-1 py-3 hover:text-brand-teal">
              Medical disclaimer
            </Link>
            <Link href="/refund" className="inline-block px-1 py-3 hover:text-brand-teal">
              Refunds
            </Link>
            <Link href="/accuracy" className="inline-block px-1 py-3 hover:text-brand-teal">
              Accuracy
            </Link>
            <Link href="/status" className="inline-block px-1 py-3 hover:text-brand-teal">
              Status
            </Link>
            <Link href="/contact" className="inline-block px-1 py-3 hover:text-brand-teal">
              Contact
            </Link>
          </div>
        </div>
      </footer>
    </div>
  );
}
