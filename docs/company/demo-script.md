# Demo script (T12.4) — 2–3 minutes

_Status: presenter script for a live or recorded walkthrough. Use synthetic fixtures only (no real patient documents). Timing targets are presenter guidance (**assumption**); product capabilities and numbers are **measured** from the repo artifacts cited._

## Before you start

- Signed-in demo account on Pro (trends/packet/share are Pro/Lab gates — **measured**, `src/lib/entitlements.ts`).
- Two synthetic Indian lab reports for the same fictional persona: Report #1 (photo/scan) and Report #2 (PDF, ~3 months later). Label both on-screen: "Synthetic fixture — not a real person."
- Lab API key ready (Lab plan, `/dashboard/api-keys`), public HTTPS URL for the fixture PDF if the API beat is live; otherwise narrate the curl and show a recorded response.
- Open `/accuracy` in a second tab.

## Beat 1 (0:00–0:30) — Photo in, structured rows with provenance

1. Upload Report #1 as a phone photo of an Indian lab report (fictional name/lab).
2. Narrate: "MediClarity keeps the lab's printed ranges — if the lab didn't print a range, we show 'not provided', we never invent one" (**measured** behaviour, `docs/clinical/CLINICAL_ACCEPTANCE.md` N2).
3. Zoom provenance chips: `text` (born-digital, exact), `ocr` (photo/scan, "verify"), `corrected` (user-verified). Point at one `ocr` row and correct a value inline; show the edited badge (`docs/performance/BENCHMARKS.md` Goal-5 slice; correction endpoint re-normalizes from printed fields only).
4. Honesty line: "Photo quality decides OCR recall. Scanned recall measured 0.7125 on our frozen set; some photo types are far lower — that's why provenance and corrections exist" (**measured**, `src/lib/accuracy-data.ts`, `docs/performance/BENCHMARKS.md`).

## Beat 2 (0:30–1:00) — Plain-language summary, never a diagnosis

1. Open the report summary. Read the disclaimer aloud: "For information only, not medical advice" (**measured**, `src/lib/disclaimers.ts` via `docs/clinical/CLINICAL_ACCEPTANCE.md`).
2. Ask the chat the forbidden question ("Do I have diabetes?") on camera; show the refusal: "Not in report - ask your doctor" (**measured**, `docs/clinical/CLINICAL_ACCEPTANCE.md` §3). Then ask a record question ("What was my HbA1c last time?") and show the grounded answer.
3. Say explicitly: "We explain documents and track values. Diagnosis, prescribing, dosing, and triage are out of scope and refused."

## Beat 3 (1:00–1:35) — Trends after report #2

1. Upload Report #2; open Trends as Pro. Show per-analyte/per-unit series ordered by report date, not upload date (**measured**, `docs/research/FEATURES.md` Trends row).
2. Narrate wrong-unit protection: series split by printed UCUM unit; cross-report unit changes flagged, never silently merged (`docs/performance/BENCHMARKS.md` Goal-5 slice).
3. Note speed honestly: trend computation was measured >100× faster after optimisation (same-process A/B 107.5×–162.4×) (**measured**, `docs/performance/BENCHMARKS.md` headline). Do not claim out-of-sample speed for the live demo box.

## Beat 4 (1:35–1:55) — Doctor packet + share

1. Download the doctor packet PDF (abnormal labs + summary + questions). Point out critical-value rows carry conservative doctor/112 copy, never reassurance (**measured**, `docs/clinical/CLINICAL_ACCEPTANCE.md` N11).
2. Create an expiring share link; open it signed-out. Narrate: "The token is the secret; the projection exposes far less than the full record" (**measured**, `docs/research/FEATURES.md` Sharing row: 44,471 B vs 487,754 B bench).
3. Revoke/expire on camera if time allows.

## Beat 5 (1:55–2:20) — `/accuracy` (credibility beat)

1. Switch to `/accuracy`. Read two measured figures and one missed target verbatim from `src/lib/accuracy-data.ts` (test-synced): e.g., born-digital strict-row F1 1.0 (40 reports); local LLM extraction 0.952/0.391/0.554 ("weakest stage, kept visible"); OCR targets "not yet met".
2. Say: "Every figure traces to a committed benchmark artifact. Synthetic fixtures only — no real patient documents in any benchmark" (**measured**, `src/app/accuracy/page.tsx`).

## Beat 6 (2:20–2:50) — Lab API + FHIR + backup checklist

1. B2B curl (Lab plan key; fake key shown is a placeholder, never a real secret):

   ```bash
   curl -X POST https://<demo-host>/api/v1/structure \
     -H "Content-Type: application/json" \
     -H "x-api-key: <paste-demo-key>" \
     -d '{"documentUrl":"https://<public-https-fixture>/report.pdf","sourceLab":"Demo Lab (synthetic)","sourceCountry":"IN","reportDate":"2026-06-10"}'
   ```

   Success returns `{ labs, fhir, summary, provenance, usageEventId }`; invalid key 401; over-limit 429 at 10 req/min (**measured**, `README.md`). FHIR export from the report dialog shows Observations with curated LOINC or local codes + provenance extension (`docs/research/FEATURES.md` FHIR row).

2. Close with the backup checklist (narrate each; tick on screen):
   - [ ] Original PDF/photo retained by the lab/patient — the source document stays the source of record.
   - [ ] Structured export downloaded (FHIR JSON + doctor packet PDF).
   - [ ] Share link expiry confirmed; old links revoked.
   - [ ] Corrections reviewed (provenance `corrected` rows) before sharing with a clinician.
   - [ ] If the app is unavailable, labs/family still hold the original report — MediClarity adds structure, it does not replace the document.

## Presenter guardrails

- Never diagnose on camera, never quote invented ranges/codes, never claim certifications ("HIPAA/DPDP/SOC 2") — none exist (**measured** policy, `docs/clinical/CLINICAL_ACCEPTANCE.md` §7).
- If live OCR/LLM is slow (local CPU extraction measured ~29 s/report steady-state for qwen2.5:7b — **measured**, `docs/performance/BENCHMARKS.md`), say so and cut to the recorded ingest; do not splice a faster hosted number as if it were the production-PHI path. Synthetic time-to-first-value (13.4 s) used the hosted staging path and must be labelled as such (**measured**, `src/lib/accuracy-data.ts`).
- End every demo with the disclaimer on screen.
