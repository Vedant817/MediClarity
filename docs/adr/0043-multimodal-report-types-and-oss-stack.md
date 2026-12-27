# ADR-0043: Multi-Modal Medical Report Strategy and Open-Source License Policy

- **Status:** Proposed (research complete; no new dependencies or live modality flags enabled)
- **Date:** 2026-12-27
- **Refs:** [MULTI_MODAL_REPORTS_AND_OPEN_SOURCE.md](../research/MULTI_MODAL_REPORTS_AND_OPEN_SOURCE.md), [ADR-0014](0014-medgemma-2-adoption.md), [ADR-0036](0036-open-ocr-interface-and-parity.md), [ADR-0038](0038-p10-expansion-flags-and-scope.md), Playbook §1 N1–N11 & P8/P10

## Context

Expanding MediClarity from lab reports to radiology (X-ray/CT/MRI/USG/mammography/dental), cardiology (ECG/Echo/TMT), spirometry, pathology, microbiology cultures/AST, prescriptions, discharge summaries, immunizations, CGM/wearables, genomics, and insurance bills carries severe accuracy, licensing, and regulatory risks if built from scratch or powered by the wrong open-source packages.

Live GitHub API verification (2026-12-27) surfaced several major commercial/maintenance traps:

- `Orthanc` DICOMweb & Stone Web Viewer plugins are **AGPL-3.0** (network copyleft).
- `Stanford-AIMI/CheXagent` is **CC BY-NC-ND 4.0** (non-commercial, no derivatives).
- `Marker` and `Surya` code is Apache-2.0, while **model weights use Modified OpenRAIL-M** (free under $5M funding/revenue only).
- `MinerU` uses Apache-2.0 with additional custom terms.
- `CogStack/MedCAT` is **archived** (moved to `CogStack/cogstack-nlp`).
- `microsoft/presidio` moved to `data-privacy-stack/presidio`.
- `Nightscout` is **AGPL-3.0**; `QuPath` is **GPL-3.0**; `AMR` is **GPL-2**.
- In India, **CDSCO MDR 2017** classifies autonomous AI diagnostic radiology/imaging tools as **Class C/D SaMD**, whereas `src/lib/interop/abdm/types.ts` currently lists 7 of the 8 official ABDM HI Types (missing `Invoice` / `InvoiceRecord`).

## Decision

1. **Adopt the Track A vs Track B boundary:**
   - **Track A (in scope, behind default-OFF flags):** non-diagnostic document/table parsing, read-only DICOM viewing (no AI pathology overlay), de-identification, structured metadata extraction, terminology linking, descriptive-only trends, and plain-language explanation of _clinician-authored report text_.
   - **Track B (out of scope / SaMD):** autonomous pixel/waveform diagnosis (`TorchXRayVision`, `MedSAM`, `CheXagent`, arrhythmia diagnosis, WSI grading, dosing/prescribing, recomputing lab/AST/GLI ranges) stays permanently prohibited under N1/N2 unless superseded by a regulated SaMD ADR with ISO 13485 / IEC 62304 / CDSCO licensing.
2. **Adopt a permissive-first open-source allowlist:** prefer MIT/Apache-2.0/BSD-2/3 components (`Docling`, `PP-StructureV3`, `Qwen3-VL`, `OHIF v3`, `Cornerstone3D`, `pydicom`, `dcmjs`, `data-privacy-stack/presidio`, `OpenMed`, `scispaCy`, `cogstack-nlp` MedCAT v2, `IndicTrans2`, `wfdb-python`, `ECG-Digitiser`, `NeuroKit2`, `MNE-Python`, `Open mHealth`, `Medplum`, `HAPI FHIR`, `OpenFDA`, `WHO ICD-11 API`, `RadLex`).
3. **Quarantine / block copyleft & non-commercial assets:** prohibit embedding `AGPL-3.0` (`Orthanc` DICOMweb plugin, `Nightscout`), `GPL-3.0` (`QuPath`), `CC BY-NC-ND` (`CheXagent`), or research-DUA datasets (`RadGraph-XL`) into production SaaS code. Any `CAUTION` license (`OpenRAIL-M`, `MinerU`, `HAI-DEF`, `CC BY-SA 4.0`, `LGPL-2.1`) requires counsel sign-off before production enablement.
4. **Sequence delivery in Tiers 0 → 3** as documented in [MULTI_MODAL_REPORTS_AND_OPEN_SOURCE.md](../research/MULTI_MODAL_REPORTS_AND_OPEN_SOURCE.md) §5:
   - Tier 0: finish core lab parity (`HA-012`, `HA-016`, live `FieldTransform`).
   - Tier 1: text/table-only reports (radiology text, discharge summaries, typed Rx, bills/NHCX, culture/AST tables).
   - Tier 2: handwritten Indian Rx (**draft-only, mandatory human verification**), read-only OHIF DICOM viewer with client-side `dcmjs` + burned-in pixel scrubbing, immunization cards, spirometry, histopathology text.
   - Tier 3: `ECG-Digitiser` display/archiving, CGM/sleep/wearables, genomics/VCF, optional WSI viewer.

## Alternatives Considered

1. **Build custom OCR / DICOM viewer / ECG digitizer in TypeScript** — rejected: far worse accuracy, high security/PHI bug risk (e.g., missed private DICOM tags or burned-in ultrasound names), high maintenance cost.
2. **Ship open imaging diagnostic models (e.g., TorchXRayVision / MedGemma image reading) directly to patients** — rejected: violates N1, high domain shift on Indian scanners, triggers Class C/D SaMD regulation.
3. **Self-host Orthanc + DICOMweb plugin inside the main SaaS stack** — rejected: AGPL-3.0 network copyleft risk; OHIF v3 (MIT) reading signed S3 objects via a static/custom DICOMweb endpoint avoids it.

## Consequences

- Clear build-vs-adopt map and license gate for every future P8/P10 task.
- Zero new npm/Python dependencies installed by this ADR; each modality enters implementation only via its own scoped task, eval dataset, verifier sign-off, and `HUMAN_ACTIONS` gate (`HA-008`/`HA-012`/`HA-016`/`HA-019`/`HA-021`/`HA-022`, plus SNOMED CT India free Affiliate License registration).
- Follow-up discovered in-repo: add `"Invoice"` to `AbdmHealthInfoType` in `src/lib/interop/abdm/types.ts` when `T8.6` resumes.
