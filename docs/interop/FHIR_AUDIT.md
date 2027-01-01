# F12 FHIR audit (Stage 5, plan §8)

Scope audited: `src/lib/fhir.ts` (`labToFhirObservation`), `src/lib/interop/fhir-bundle.ts`
(bundle builder, delegates to the same mapper), `src/app/api/reports/[id]/fhir/route.ts`
(owner export), and the Lab API consumers (`src/app/api/v1/structure`, `src/app/api/v1/hl7`,
`src/lib/lab-jobs.ts`), which all share the one mapper.

## Findings

1. **Patient corrections were indistinguishable from lab results (fixed).**
   Observations always carried `status: "final"` with no mark that the patient
   edited the value after receipt. A receiving system could not tell a
   lab-issued value from a patient correction. FHIR `amended`/`corrected`
   statuses describe the _performer's_ lifecycle, so borrowing them for a
   patient edit would misrepresent provenance. Resolution: status stays
   `final` (the lab's result lifecycle), and patient-corrected values now
   carry the `patient-correction` extension (`valueBoolean: true`) plus a
   note stating this is not a lab-issued amendment and quoting the printed
   original value/unit. Both the plain collection route and bundle builder
   inherit this because they share the mapper.
2. **Ungrounded values were silent (fixed).** Rows whose value was not found
   on its own printed line (R01 `valueGrounded === false`) now carry an
   explicit review note in the Observation.
3. **Final-status default evaluated (kept, with rationale).** Extraction
   confidence (OCR vs born-digital) is _our_ processing provenance, not the
   lab's result lifecycle; downgrading to `preliminary` would misstate the
   lab's status. `final` remains correct for lab-printed values, with
   mapping/extraction caveats in notes and mapping-provenance extensions.
   Lab-issued amendments remain distinct: they arrive as new reports from
   the lab, never as patient corrections (which are append-only LabCorrection
   revisions, flagged per finding 1).
4. **Provenance preserved:** source lab (note + bundle Organization),
   printed range only when `referenceRangeSource === "lab_provided"`
   (bundle path; the plain mapper emits the stored printed bounds),
   curated-LOINC fail-closed coding with mapping version/method extension,
   local-code system for unmapped analytes, disclaimer on every response.
5. **Subject scoping (F01):** the owner export route now resolves
   `?profile=` deny-by-default like report detail — mixed-subject and
   foreign requests are the same opaque 404. Lab API (API-key) paths are
   account-scoped by key and unchanged.

## Remaining (tracked, not in this slice)

- Independent FHIR validator pass against the emitted resources (HA-gated
  tooling/budget) and version pinning per consumer.
- Import direction (`fhir-import.ts` exists): subject resolution on import,
  duplicate/revision detection across PDF/FHIR/HL7 arrivals.
- ABDM sandbox/linkage: blocked on HA-019 + legal approval; no live calls.
- Clinician collaboration beyond share packets: F12 §collaboration.
