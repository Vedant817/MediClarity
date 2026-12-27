# YC application draft (T12.2)

_Status: draft only. [TBD by founder] fields must be completed from verified records before submission. Nothing here has been submitted. Every number is labelled **measured** (repo artifact cited), **sourced** (verified URL/fact — none claimed without verification), or **assumption**._

## What are you building?

MediClarity turns lab PDFs and phone photos into source-linked, comparable lab rows. The consumer product adds plain-language explanations, trends over time, expiring doctor/family shares, a doctor packet PDF, medication extraction, education cards, and conservative care direction. The Lab plan exposes the same OCR → normalized JSON → FHIR-shaped Observation pipeline through an API (`POST /api/v1/structure`, `x-api-key`, 10 req/min) (**measured**, `README.md`, `src/config/product.ts`).

It is health-information software, not a diagnostic or emergency service. It never says "you have X", never prescribes or doses, never invents reference ranges (a range appears only when the lab printed one), and never invents LOINC codes (codes come only from the curated table; otherwise a local code with provenance) (**measured**, `docs/clinical/CLINICAL_ACCEPTANCE.md`).

Features implemented today (**measured**, `README.md`, `src/lib/entitlements.ts`): upload (PDF/photo) → structured rows with provenance tiers (`text` / `ocr` / `corrected`), summary with disclaimer, record chat over the user's own reports, trends (Pro/Lab), doctor packet, FHIR export, expiring share links, Lab Structure API + lab branding, medications, appointments/reminders, voice assistant (Cloudflare Worker), and a public `/accuracy` page whose figures are test-synced to benchmark artifacts (`src/lib/accuracy-data.ts`).

## Why now?

Three measured changes in this repo make the wedge buildable now (**measured**):

1. Self-hosted inference is the PHI default: Ollama on-box handles extraction/summary/chat; Groq is refused in production and hosted-opt-in only elsewhere (`docs/security/DATA_FLOW_POLICY.md`).
2. Accuracy is measurable and published: golden-set eval, MediClarity-IN frozen set (222 reports / 859 rows), and a public `/accuracy` page (`src/lib/accuracy-data.ts`, `docs/performance/BENCHMARKS.md`).
3. The boring-but-hard parts exist: entitlements/billing (Stripe; Razorpay config for INR), FHIR builder with curated-code re-check, hash-chained audit log, expiring shares (`README.md`, `docs/research/FEATURES.md`).

The market-timing claim beyond these engineering facts is an **assumption** to test with pilots, not a sourced market size. No market-size figure is quoted in this draft.

## Who are your users?

Hypothesis (**assumption**, unvalidated): people in India who repeat the same lab tests over months (the "chronic wedge" in `docs/company/landing-copy.md`) and want trends + a packet for their clinician, plus small/mid labs that need structured output without building OCR pipelines. Free allows 3 reports/month; Pro unlocks the longitudinal record; Lab adds keyed API access (**measured**, `src/config/product.ts`).

## Progress

Built solo, working product, no invented traction. Measured evidence (**measured**, artifacts cited):

- Golden-set eval (7 reports, 55 rows): extracted row count 100%, flag accuracy 1.0, canonical coverage 1.0, coding accuracy 1.0, value precision/recall/F1 1.0/1.0/1.0 (`docs/clinical/CLINICAL_ACCEPTANCE.md` §5). Small deterministic-layer set — stated as such.
- MediClarity-IN (222 reports / 859 rows): born-digital text-layer strict-row F1 1.0 (40-report subset); scanned RapidOCR strict-row recall 0.7125; local qwen2.5:7b LLM extraction precision/recall/F1 0.952/0.391/0.554 (weakest stage, kept visible); normalization invented values/ranges none (0 of 859) (`docs/eval/RESULTS.md` via `src/lib/accuracy-data.ts`). OCR targets (scanned ≥0.96, photos ≥0.93) are **not yet met** (`src/lib/accuracy-data.ts` caveats).
- Safety: red-team categories 8/8 passing (diagnosis, dosing, emergency, Hindi/Hinglish parity, injection probes) (`docs/performance/BENCHMARKS.md` Suite 3); deterministic gates 0 unsafe outcomes on 169 prompts, with 41 model-layer prompts explicitly unclaimed without a live model (`docs/clinical/CLINICAL_ACCEPTANCE.md` §5).
- Performance: synthetic time-to-first-value 13.4 s unthrottled / 19.5 s Slow-4G (hosted staging path, not production-PHI latency); local load 2,160 requests / 0 errors; signed-in mobile Lighthouse 93, LCP 2201 ms on localhost (`src/lib/accuracy-data.ts`, `docs/performance/BENCHMARKS.md`). SLO numbers in `docs/ops/SLO.md` are targets, not measured results.
- Users, pilots, revenue: [TBD by founder] — insert only verified analytics/billing figures (see `docs/company/metrics-spec.md` for definitions). No customer, LOI, testimonial, or revenue figure is claimed in this draft.

## Revenue / business model

Catalog (**measured**, `src/config/product.ts`): Free 3 reports/mo. Pro USD $19/mo ($190/yr). Lab API USD $99/mo ($990/yr) + $0.05/report usage. One-time credit pack: 10 reports for $5. INR plan prices in the same file are proposed experiment configuration, not charges (file header). USD is the live Stripe price set per that header.

Unit economics are modelled, not proven: `docs/company/financial-model.md` + `docs/company/financial-model.csv` (generated by `scripts/company/build-financial-model.ts` from `docs/company/model-inputs.json`). All COGS/CAC/conversion/churn inputs there are labelled **assumption / TBD — verify**. Key honesty note from the model: at pessimistic COGS ($0.20/report, assumption) the $0.05 Lab usage fee alone does not cover variable cost; the Lab subscription carries it. At base COGS ($0.08/report, assumption) Lab gross margin is ~43% (model output, assumption-driven).

Current revenue: [TBD by founder].

## Competitors

See `docs/company/competitors.md` (T12.1). External prices/policies are unverified `TBD (verify vendor site before use)` — nothing invented. Category summary: one-report explainers (Docus.ai, LabGPT, Wizey, PharmEasy Swasth.AI, Tata 1mg Smart Report — verify each), symptom assessment (Ada, Buoy — different job; MediClarity never diagnoses), clinician tools (OpenEvidence, Glass Health), and integration infra (Redox, 1upHealth, Particle Health, Zus Health; Medplum as infra/substrate, not competitor). Differentiation hypothesis (**assumption**): longitudinal trends + packet + provenance/never-invent discipline + self-hosted default + published accuracy, sold to repeat-lab patients and labs via the Structure API.

## What insight have you discovered?

Working hypothesis (**assumption**, to validate): the valuable unit is not the single report explanation — it is the comparable longitudinal record. A person re-testing HbA1c/lipids/kidney markers needs (a) values kept with the lab's printed ranges and units, (b) a trend that respects units and report dates, (c) a packet a clinician can act on, and (d) the discipline that nothing is invented when the print is unclear. The repo encodes this as product rules: ranges only from print, codes only from the curated table, provenance tier per value, corrections append-only (`docs/clinical/CLINICAL_ACCEPTANCE.md`, `docs/performance/BENCHMARKS.md` Goal-5 slice).

## Why are you the person to build this? Why solo?

Solo founder building in India (**measured** context: repo, docs, and benchmarks are the founder's solo build record; owner named in `docs/clinical/CLINICAL_ACCEPTANCE.md` and `docs/ops/SLO.md`).

- [TBD by founder] — personal motivation, domain exposure, and why this problem, in the founder's own words.
- [TBD by founder] — hours/week, runway constraints, and what changes with funding (e.g., clinical review HA-007, legal review HA-008; see `docs/clinical/CLINICAL_ACCEPTANCE.md`).

Solo-risk acknowledgement: clinical/legal review is pending human sign-off (HA-007/HA-008), production PHI deployment needs credentials/deploys only a human can approve, and solo pace is the bottleneck. Funding use would prioritise validation (pilots, eval expansion, review) over feature sprawl.

## Company / equity / entity

- Entity / incorporation: [TBD by founder] `[HA]`
- Cap table / equity split: [TBD by founder] `[HA]`
- IP assignment: [TBD by founder] `[HA]`

See `docs/company/data-room-checklist.md` (T12.11). No entity, equity, or certification claim is made here.

## Risks

- Accuracy risk (measured): photo/OCR recall varies sharply by input type (e.g., scanned 0.7125; photo_crop 0 in one measured set — `docs/performance/BENCHMARKS.md`); local LLM extraction recall is the weakest stage (0.391). Mitigated by provenance labels, corrections, and fail-closed behaviour — not eliminated.
- Privacy/regulatory risk: transitional processors (Mistral OCR, Cloudinary, Workers AI voice) still touch PHI paths; target state is self-hosted/India-region (`docs/security/DATA_FLOW_POLICY.md`). No compliance/certification claim is made (N9/N10). Legal review pending (HA-008).
- Distribution risk (**assumption**): India pharmacy/lab incumbents have reach a solo founder lacks. Mitigation hypothesis: lab B2B wedge + chronic-community pilots (drafts in `docs/company/outreach/templates.md`; human sends everything).
- Economics risk (modelled, assumption): Lab per-report fee ($0.05, measured price) vs variable COGS (assumption range $0.03–$0.20/report in `model-inputs.json`). Needs vendor quotes + self-hosted run costs before pricing is trusted.

## How will you get users (first 100)?

Draft plan in `docs/company/launch-plan.md` (T12.7); templates in `docs/company/outreach/templates.md` (T12.8). All sends/submits are human actions.

1. Lab partnerships in one city cluster (local labs/chains/clinics) offering the Structure API pilot — drafts only.
2. Chronic-care communities (diabetes/thyroid/lipid repeat-testing groups), respecting each community's rules; value = trends + packet, never diagnosis.
3. Public accuracy page + non-diagnostic SEO explainers ("how to read your report", "what provenance means") — no disease claims.
4. Founder-led posts (Product Hunt, Indie Hackers India, X/LinkedIn, Reddit where rules allow) with measured numbers only.

Success metric for the pilot (**assumption** targets, definitions in `docs/company/metrics-spec.md`): activation (upload→result viewed), week-4 retention, Free→Pro conversion. Targets are set in the metrics spec as planning assumptions, not results.

## Anything else?

- Demo: `docs/company/demo-script.md` (T12.4). Video: `docs/company/video-script.md` (T12.3) — 155 spoken words (verify count at recording).
- Financials: `docs/company/financial-model.md` (T12.6). Metrics: `docs/company/metrics-spec.md` (T12.9).
- Open founder items: traction/revenue figures, entity/equity, motivation paragraph, lab pilot names (real only), and any LOIs (real only — never fabricated).

## Pre-submit checklist

- [ ] Replace every `[TBD by founder]` with verified figures (analytics export + billing records).
- [ ] Founder reads the video script aloud; confirms ≤60 s and word count.
- [ ] No competitor price/policy quoted without a dated vendor-site check recorded in `docs/company/competitors.md`.
- [ ] No "HIPAA compliant / DPDP certified / SOC 2 certified" or diagnostic language anywhere (N9/N10).
- [ ] Human submits; this draft never auto-submits.
