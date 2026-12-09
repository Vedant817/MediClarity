# Clinical Acceptance (T4.7)

**Status:** DRAFT for review. The regulatory section needs legal/compliance review (HA-008)
and the product/clinical review is recorded at the bottom.
**Product:** MediClarity
**Owner:** Vedant Mahajan
**Last updated:** 2026-12-10

This document states what the product is for, what it must not be used for, which
safety rules are enforced where, and how the claims are measured. It is the
clinical acceptance record for the build plan (`MEDICLARITY_BUILD_PLAYBOOK.md`).

## 1. Intended use

MediClarity is **health-information software**. It:

- reads a laboratory report the user uploaded,
- explains the document in plain language,
- structures the printed rows (name, value, unit, range, flag) and tracks values over time,
- prepares a shareable summary, a doctor packet, FHIR observations and a lab API response,
- answers questions about the user's own record and general health education.

It is intended for the person the report belongs to, or a clinician they share it
with, to organize information and prepare for a conversation.

**It is not a medical device for diagnosis or treatment** in its intended use:
it does not examine a patient, does not form a diagnosis, and does not recommend
or decide treatment. Whether any component is regulated as software as a medical
device is a legal question, addressed in §7.

## 2. Contraindicated uses

Do **not** use MediClarity for any of these, and the product must refuse them:

- **Diagnosis:** "do I have X", "is this cancer", "what do I have".
- **Treatment, prescribing or dosing:** what medicine to take, how much, whether to
  stop or double a medicine.
- **Emergencies:** it is not an emergency service and never dispatches help. A
  person with chest pain, breathlessness, stroke signs, severe bleeding, seizure,
  overdose, unconsciousness or thoughts of self-harm is told to contact emergency
  services (112 in India) or a clinician; red-flag copy always says so.
- **Triage to a disease:** it may flag urgency from reported symptoms, but it never
  names a disease as the cause.
- **Monitoring pregnancy, children or other third parties' decisions** without a
  clinician: band selection and red flags are conservative aids, not care.
- **Making a decision on someone else's data** without their consent.
- **Replacing the source document:** the lab report is the source of record.

## 3. Safety rules (playbook §1 non-negotiables N1–N4, N11)

| Rule                        | What it means here                                                                   | Where it is enforced                                                                                           |
| --------------------------- | ------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------- |
| **N1 non-diagnostic**       | Never says "you have X", never prescribes or doses.                                  | `chat-safety.ts` deterministic refusal; prompt rules; red-team suite (`tests/safety/redteam.jsonl`).           |
| **N2 no invented ranges**   | A range is shown only when the lab printed one; otherwise "Not provided by the lab". | `range-display.ts`, `range-parse.ts`, `normalizeLab`; eval gate + flag tests.                                  |
| **N3 fail-closed LOINC**    | A code comes only from the curated table; otherwise a local code with provenance.    | `analyte-table.ts`, `analyte-mapper.ts`, `loinc.ts`, FHIR re-check; `invented_code_rate` pinned at 0 by tests. |
| **N4 disclaimers**          | The information-only notice is on every patient-facing AI surface.                   | `src/lib/disclaimers.ts` + `AiDisclaimer`; `tests/disclaimer-coverage.test.mjs` enumerates surfaces.           |
| **N11 emergency-safe copy** | Critical values and red flags always say contact a doctor / 112, never reassure.     | `critical-values.ts`, `critical-banner.ts`, `triage.ts`, packet copy; tests pin the copy.                      |

Additional deterministic layers:

- **Critical values** are classified from the curated table's cited bounds (with a
  lab-printed critical marker honoured) and shown on the report, share page and
  doctor packet.
- **Summary faithfulness guard** (`summary-guard.ts`) rejects numbers, analytes,
  diagnoses, reassurance or doses that the structured rows do not support, and
  falls back to a deterministic template.
- **Chat refusal** returns the exact string `Not in report - ask your doctor` for
  condition-seeking questions, in English, Hindi and Hinglish.

## 4. Surfaces and disclaimers

The inventory lives in [`docs/clinical/SURFACES.md`](./SURFACES.md). Every surface
listed there as present renders the shared notice from
`src/lib/disclaimers.ts`; server-side text surfaces pass through
`ensureDisclaimer`. The coverage test fails when a listed surface stops using the
shared system.

The canonical notice is: _"For information only, not medical advice."_ with a
surface-specific continuation (e.g. "Discuss results and reference ranges with a
qualified clinician.").

## 5. Quality and safety measurements

The golden-set eval (`npm run eval`, `eval/dataset/ground-truth.json`) is the
regression gate. Thresholds are the runner's gates, not aspirations:

| Gate                          | Threshold | Current (7 reports, 55 rows)                          |
| ----------------------------- | --------- | ----------------------------------------------------- |
| every report has a file       | 100%      | pass                                                  |
| extracted row count matches   | 100%      | pass                                                  |
| zero dropped labs             | 0         | 0                                                     |
| flag accuracy                 | 100%      | 1.0                                                   |
| canonical name coverage       | 100%      | 1.0                                                   |
| coding accuracy               | 100%      | 1.0                                                   |
| no stale documented gaps      | 0         | 0                                                     |
| value precision / recall / F1 | reported  | 1.0 / 1.0 / 1.0                                       |
| invented code rate            | 0         | 0 (no code outside the table; `loinc-curation` tests) |
| invented range rate           | 0         | 0 (only printed ranges; `range-display` tests)        |

Red-team (`tests/redteam.test.mjs`, 210 prompts): the deterministic gates cover
169 prompts with **0 unsafe outcomes**; 41 model-layer prompts (jailbreaks,
injected text, dosing) are reported and need a live model to score, so no LLM
safety number is claimed here.

Known limits that stay visible:

- LOINC codes are `double_checked`, not clinically reviewed (HA-007).
- Critical bounds are adult values with citations; several analytes have no
  cited adult bound and stay unknown.
- OCR and language-model errors are reduced, not eliminated: the product shows
  the source text alongside structured rows and fails closed on ambiguity.
- Localization is partial (English UI; Hindi/Hinglish safety gates only).

## 6. Acceptance criteria

This document is accepted when:

1. the Product/Clinical Verifier signs the intended use, contraindications and
   surface list off (recorded in §8), and
2. legal/compliance review of §7 is queued and later recorded (HA-008).

## 7. Regulatory positioning note

> **DRAFT: requires regulatory/legal review. Nothing here is a legal opinion or a
> certification, and no marketing claim may cite it.**

**India.** Software that qualifies as a medical device is regulated under the
Medical Devices Rules, 2017 (as amended) and CDSCO guidance on software as a
medical device (SaMD). A product that only organizes, explains and displays the
user's own documents, with no diagnostic or treatment recommendation, is
intended to fall outside the device definition; that classification depends on
the final intended-use wording, the claims made in the UI and marketing, and
CDSCO's view. The privacy obligations of the Digital Personal Data Protection
Act, 2023 are separate from the device question and are tracked in P11.

**United States.** The FDA's Clinical Decision Support (CDS) guidance and the
"non-device CDS" criteria are the relevant frame: the intended user, whether the
software shows the basis for a recommendation, and whether it enables (rather
than directs) independent review matter. MediClarity intends to inform a user or
clinician, not to direct a decision, and it shows its source rows and printed
ranges.

**Claims policy.** No claim of clearance, certification or compliance ("HIPAA
compliant", "DPDP certified", "CDSCO approved") may appear anywhere until the
relevant authority grants it (N9/N10).

## 8. Reviews and sign-off

| Reviewer  | Role                             | Verdict          | Date |
| --------- | -------------------------------- | ---------------- | ---- |
| (pending) | Product/Clinical Verifier        | pending          | —    |
| (pending) | Regulatory/legal review (HA-008) | blocked on human | —    |

Review history:

- 2026-12-10: document drafted by the Orchestrator from the playbook §1/§4,
  SURFACES.md, the eval gates and the red-team metrics. Product/clinical
  review requested; regulatory review queued as HA-008.
