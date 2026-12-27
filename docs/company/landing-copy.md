# Landing page copy (T12.7a) — non-diagnostic chronic wedge

_Status: draft copy only. Publish from the real product pages after human review; keep the disclaimer block on every AI surface. Prices/features below are **measured** from `src/config/product.ts`, `src/lib/entitlements.ts`, and `README.md`. No testimonials, user counts, or accuracy superlatives are claimed._

## Hero

**Your lab reports, comparable over time.**

Upload a lab PDF or phone photo. MediClarity structures every printed row — test, value, unit, and the lab's own reference range — explains it in plain language, and tracks how values move with each new report.

_For information only, not medical advice. MediClarity does not diagnose, prescribe, or dose. Discuss results with a qualified clinician._

_CTAs:_ `Try the sample report` · `Upload your report` · `See measured accuracy`

## Sub-hero trust strip (measured, linkable)

- Printed ranges only. If the lab didn't print a range, we say so — we never invent one.
- Every value shows provenance (text layer / OCR / your correction).
- Public accuracy page with reproducible benchmarks — including targets we haven't met yet. → `/accuracy`

## How it works (3 steps)

1. **Upload.** PDF or phone photo of a lab report. Blurry, skewed, or WhatsApp-compressed photos are guided (retake tips), not silently trusted.
2. **Check the rows.** Structured labs linked to the source print, with flags against the lab's own ranges. Correct anything inline; corrections are append-only history.
3. **Track + prepare.** Second report unlocks trends by test and unit, a doctor packet for your visit, and an expiring share link for family/clinicians.

## Chronic wedge section

### Re-testing the same markers? Keep the comparison.

Diabetes, thyroid, lipid, and kidney follow-ups repeat the same tests. MediClarity lines them up by test, unit, and report date — never by upload order — so your clinician sees movement, not a pile of PDFs. (Made-up example values are labelled synthetic wherever shown.)

## What we never do

- Diagnose ("you have X") — refused, in English, Hindi, and Hinglish safety gates.
- Prescribe or dose, or replace your clinician's judgement.
- Invent reference ranges or medical codes when the print is unclear.
- Reassure on critical values: red-flag copy directs you to a doctor / emergency services (112 in India).

## Pricing (measured catalog)

|                          | Free    | Pro               | Lab API                 |
| ------------------------ | ------- | ----------------- | ----------------------- |
| Price                    | ₹0 / $0 | $19/mo or $190/yr | $99/mo + $0.05/report   |
| Reports                  | 3/month | Unlimited\*       | Unlimited\* + API usage |
| Trends, packet, shares   | —       | Included          | Included                |
| Structure API + branding | —       | —                 | Included                |

\*Per `src/config/product.ts` (`maxReportsPerMonth: null` = unlimited in catalog). Fair-use/anti-abuse limits, if any, must match the live terms before publishing. INR prices: shown only once the founder confirms live INR charging (config currently marks INR as proposed experiment values). One-time pack: 10 reports for $5.

## Data handling (honest summary)

- Default PHI inference is self-hosted on-box (Ollama); hosted LLMs are refused for production PHI paths.
- Transitional processors (OCR vendor, document storage, voice) are disclosed in the data-flow policy; migration to India-region storage is tracked, not claimed as done.
- Analytics uses an allowlist only: no analyte names, values, or ranges are sent to product analytics.
- Links: Privacy · Data-flow policy summary · Accuracy methodology (`/privacy`, `/accuracy`). No "HIPAA compliant / DPDP certified / SOC 2" claim — none exists.

## FAQ

**Is this a diagnosis?** No. It explains your document and tracks values. Questions seeking a diagnosis are refused ("Not in report - ask your doctor").

**Where do reference ranges come from?** Only from your lab's print. Missing range = "Not provided by the lab".

**English only?** Summaries support translation + read-aloud; safety gates cover Hindi/Hinglish; full UI localisation is partial. (If this changes, update from the product, not from this draft.)

**Can my family/clinic see a report?** Pro/Lab expiring share links (token URL, no login needed to view) and a downloadable doctor packet.

**Can labs use it?** Yes — the Lab Structure API turns a public document URL into structured labs + FHIR + summary (10 req/min).

## Final CTA

**Start with the sample report. See provenance, trends, and what we refuse to invent.**

_For information only, not medical advice._
