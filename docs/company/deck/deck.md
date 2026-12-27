---
marp: true
title: MediClarity — investor deck (draft)
theme: default
paginate: true
---

# Slide 1 — MediClarity

## Lab reports, explained honestly. Measured, not marketed.

Solo founder, India. Health-information software — not diagnostic, not an emergency service.

Traction and ask: **[TBD by founder]** (see Slide 11–12). Public accuracy: `/accuracy`.

---

# Slide 2 — Problem

- Repeat lab reports are hard to compare: values, units, and printed ranges scatter across PDFs and phone photos.
- Doctor visits start from memory, not longitudinal history.
- One-shot explainers answer once; chronic follow-up needs a comparable record over time.

_Framing is qualitative; no market statistic is claimed on this slide._

---

# Slide 3 — Solution

**Photo/PDF in → comparable record out.**

- Structured rows (test, value, unit, source range, flag) with provenance per value: `text` / `ocr` / `corrected`
- Printed ranges only — never invented; codes only from the curated table — never invented
- Plain-language summary (disclaimed), trends by test/unit, doctor packet PDF, FHIR export
- Lab Structure API for labs: `POST /api/v1/structure` → labs + FHIR + summary + provenance

---

# Slide 4 — Why now

- **Self-hosted is the PHI default:** Ollama on-box; Groq refused in production (`docs/security/DATA_FLOW_POLICY.md`).
- **Accuracy is publishable:** frozen eval sets + public `/accuracy`, test-synced to artifacts.
- **Plumbing exists:** entitlements + Stripe billing, FHIR builder, hash-chained audit, expiring shares.

_Market-timing beyond these engineering facts is an assumption to validate with pilots._

---

# Slide 5 — Product

| Plan    | Who                 | Measured catalog (`src/config/product.ts`)                                        |
| ------- | ------------------- | --------------------------------------------------------------------------------- |
| Free    | Try it              | 3 reports/month; summaries + Q&A                                                  |
| Pro     | Longitudinal record | $19/mo ($190/yr); trends, share, packet, meds, education, triage (non-diagnostic) |
| Lab API | Labs/orgs           | $99/mo ($990/yr) + $0.05/report; keyed API + branding                             |

Credit pack: 10 reports for $5. INR prices in config are proposed experiment values, not charges. Gates measured in `src/lib/entitlements.ts`.

---

# Slide 6 — Accuracy methodology (honest)

- Golden set (7 reports, 55 rows): count/flag/coverage/coding/value F1 = 1.0 — deterministic layer, small set. _Measured_ (`docs/clinical/CLINICAL_ACCEPTANCE.md`).
- MediClarity-IN (222 reports / 859 rows): born-digital F1 1.0 (40-report subset); scanned OCR recall 0.7125; local LLM extraction 0.952 / 0.391 / 0.554 — weakest stage, kept visible. _Measured_ (`src/lib/accuracy-data.ts`).
- Normalization invented values/ranges: **none (0 of 859)**. Red-team categories: **8/8**. _Measured._
- Targets **not yet met**: OCR scanned ≥0.96 / photos ≥0.93. Time-to-first-value 13.4 s is synthetic staging path, not prod-PHI latency.

_Full method: `/accuracy` + `docs/performance/BENCHMARKS.md`._

---

# Slide 7 — Business model

Prices measured (Slide 5). Margins below are **model output from explicit assumptions** (`docs/company/financial-model.md`, generated CSV) — not booked economics:

| Scenario                 | Pro gross margin | Lab gross margin | 10-pack margin |
| ------------------------ | ---------------- | ---------------- | -------------- |
| Low (COGS $0.20/report)  | 92.4%            | 16.2%            | 51.1%          |
| Base (COGS $0.08/report) | 93.8%            | 43.2%            | 75.1%          |
| High (COGS $0.03/report) | 94.6%            | 63.5%            | 85.1%          |

Honest flag: Lab $0.05/report usage fee < pessimistic COGS — subscription carries it. COGS/CAC/churn are `TBD — verify`.

---

# Slide 8 — GTM (plan, not results)

- **Wedge:** repeat-testing chronic patients (trends + packet value on report #2+).
- **B2B:** small/mid labs via Structure API pilot (synthetic demo first).
- **Trust-led:** public accuracy, non-diagnostic SEO explainers, founder build-in-public.
- **Channels:** lab outreach, chronic communities (rule-respecting), Product Hunt / Indie Hackers India / X / LinkedIn / Reddit where allowed.

_Drafts only — human sends. Detail: `docs/company/launch-plan.md`._

---

# Slide 9 — Competition

One-report explainers, symptom checkers (different job — we never diagnose), clinician tools, and infra (Redox, 1upHealth, Particle, Zus; Medplum substrate) crowd the map. External prices/policies: **unverified — `TBD (verify vendor site before use)`** (`docs/company/competitors.md`, T12.1).

Our hypothesis: longitudinal record + provenance discipline + published accuracy wins repeat-testing users and API-first labs. _Assumption, to test._

---

# Slide 10 — Moat hypothesis

- Curated analyte/LOINC table + eval harnesses that catch regressions (repo-measured discipline).
- Consented longitudinal habit: trends/packet lock-in on report #2+ — **hypothesis, no data asset claimed today**.
- Lab integrations: structure API + FHIR output as switching-cost surface — **hypothesis**.

_No proprietary patient-data moat is claimed. Any future data use needs consent + verifier sign-off._

---

# Slide 11 — Traction

**[TBD by founder]** — insert only verified numbers (definitions: `docs/company/metrics-spec.md`):

- Activated users / week-4 retention: [TBD by founder]
- Free→Pro conversion: [TBD by founder]
- Lab pilots / API tenants: [TBD by founder — real only]
- Revenue / MRR: [TBD by founder]

Instrumentation readiness is measured: allowlisted events in `src/lib/analytics.ts`; emission gaps tracked in `docs/company/metrics-spec.md` (allowlisted ≠ emitted).

---

# Slide 12 — Team & ask

- **Founder:** Vedant Mahajan, solo (`docs/clinical/CLINICAL_ACCEPTANCE.md`, `docs/ops/SLO.md`). Additional team: [TBD by founder].
- **Ask:** [TBD by founder] — amount, instrument, entity, runway.
- **Use of funds (categories only):** pilot validation, eval expansion, clinical/legal review (HA-007/HA-008), India-region production hardening.

_Entity/cap table/IP: `[HA]` placeholders in `docs/company/data-room-checklist.md`. Draft only — founder confirms before circulating._
