# Launch plan (T12.7b) — draft only, human executes every send/submit

_Status: plan draft. No account, post, or outreach has been executed. Success is measured with `docs/company/metrics-spec.md` definitions; targets there are **assumptions**, not results._

## Wedge & promise (non-diagnostic)

- **Who first:** people in India re-testing the same markers (diabetes/thyroid/lipids/kidney follow-ups), plus small/mid labs needing structured output.
- **Promise:** comparable longitudinal record with provenance — trends + doctor packet on report #2+. Never diagnosis, prescribing, dosing, or triage.
- **Proof asset:** public `/accuracy` with measured numbers and missed targets stated (`src/lib/accuracy-data.ts`).

## Sequencing (indicative — **assumption**)

| Week | Move                                                                                                                     | Asset                                                                           |
| ---- | ------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------- |
| 0    | Freeze claim set: prices/features from `src/config/product.ts` + `README.md`; founder completes every `[TBD by founder]` | This pack                                                                       |
| 1–2  | Lab outreach to a small city cluster (local labs → chains → clinics) with synthetic-demo calls                           | `docs/company/outreach/templates.md` (drafts; human sends)                      |
| 2–3  | Chronic-community pilots (admin consent first; value = trends/packet help)                                               | Community-safe post drafts                                                      |
| 3–4  | Founder launch: Product Hunt + Indie Hackers India + X/LinkedIn build-in-public with measured numbers only               | Demo (`docs/company/demo-script.md`), video (`docs/company/yc/video-script.md`) |
| 4+   | Non-diagnostic SEO explainers (below); Reddit only where subreddit rules clearly allow founder disclosure                | Landing copy (`docs/company/landing-copy.md`)                                   |

## Channels

- **Product Hunt:** launch with synthetic demo video + `/accuracy` link. Hunter/founder disclosure per PH rules [verify at submit; human submits].
- **Reddit:** read each subreddit's rules first; lead with disclosure ("I built this"), no vote-seeking, no medical-advice threads, no patient stories. If rules prohibit self-promotion, participate helpfully or skip — never astroturf.
- **Indie Hackers India:** build-in-public posts (eval misses included); monthly metric updates using `docs/company/investor-update-template.md` numbers.
- **X / LinkedIn:** short measured claims only (cite `/accuracy`); synthetic screenshots; disclaimer in bio/posts about health info.
- **SEO (non-diagnostic explainer topics):** "how to read the printed ranges on your lab report", "text vs OCR provenance: why we label every value", "what a doctor packet includes", "FHIR export for your records", "preparing questions for your clinician after repeat labs". Each page: information-only disclaimer, no disease page-templates, no "you have X" copy.
- **Lab partnerships:** synthetic-demo first (never ask a lab to send real patient PDFs to an unverified endpoint); Structure API curl walkthrough; written data terms before any live PHI pilot.

## Guardrails (non-negotiable)

- Synthetic fixtures only in all public demos/posts. No real patient documents, names, or stories.
- No invented users/revenue/testimonials/LOIs; `[TBD by founder]` stays until verified.
- No certification/diagnostic claims anywhere (N9/N10).
- Human reviews and sends every message/post/application. Templates in `outreach/` are drafts with variables only.

## Pilot success criteria (definitions in `metrics-spec.md`; targets = **assumption**)

- Activation: signup → first result viewed ≤24 h.
- Retention: week-4 active (report processed or trend viewed, days 22–28).
- Conversion: paywall-shown → checkout → subscription (per feature/plan).
- Lab API: key created → repeat processed ≤7 days; p95 latency/error budget per `docs/ops/SLO.md` targets (targets, not results).
- Report to `docs/company/investor-update-template.md` monthly with formulas linked, including misses.

## Risks & mitigations

| Risk                                           | Mitigation                                                                        |
| ---------------------------------------------- | --------------------------------------------------------------------------------- |
| Incumbent distribution (India labs/pharmacies) | B2B wedge + trust-led accuracy; measure pilot conversion before scaling spend     |
| Photo/OCR misses undermine trust               | Provenance labels, corrections, retake guidance; publish per-type recall honestly |
| Community-rule backlash                        | Admin consent, disclosure, genuine help; skip promotional posts where banned      |
| Solo-founder bandwidth                         | One city cluster + one community at a time; batch founder posts weekly            |
