# ADR-0020: Formal deferrals for unmeasured benchmark dimensions

- Status: Accepted (deferrals with revisit triggers)
- Date: 2026-12-12
- Phase/Task: Goal 3/7 suite completion record

## Context

Goal 3/7 named dimensions that were not measured this round. Per gap G's
rule (nothing stays "pending" without a measured result, an active dated
task, or a formal ADR deferral), each is recorded here with its reason
and trigger instead of silently missing.

## Deferred items

1. **Multi-patient-risk inputs** (mixed-patient pages, wrong-patient
   contamination). Deferred to Goal 4 suite v2: the generator needs a
   two-patient layout mode and the ingest boundary needs a defined
   expected behavior (refuse vs split) before scoring is meaningful.
   Trigger: ingest gains a patient-identity consistency check.
2. **Patient-name/date extraction accuracy as pipeline fields.** The
   scorer now reports patient/date _presence_ recall in extracted text
   (born-digital + OCR stages), but `extractStructuredLabs` returns
   lab rows only — there is no patient/date extraction stage to score.
   Building one is product work (ingest metadata), not benchmark glue.
   Trigger: a patient/date extraction stage ships.
3. **OmniDocBench, SROIE, CORD public suites.** FUNSD (CER) was run;
   the others need dataset-specific downloads/annotation parsing and
   measure receipt/layout skills adjacent to, not central to, lab
   reports. Trigger: Goal 4 OCR suite expansion; download scripts
   follow the FUNSD pattern already committed.
4. **Surya/Marker, Docling, olmOCR engines.** Not evaluated: torch-heavy
   stacks beyond docTR, and the Ollama VLM covers the modern
   vision-language slot with measured numbers. Trigger: a candidate
   beats docTR/VLM on MediClarity-IN subset in a screening run.
5. **PaddleOCR on this stack.** Discarded here with evidence (meson/
   GCC build failure on Python 3.14), revisit on a Python 3.12 venv.

## Targets honesty

Suite targets (scanned F1 ≥ 0.96, photos ≥ 0.93, p95 ≤ 10 s CPU) are
**not met** by any single engine measured (best subset: VLM 92.6%
strict rows at ~55 s/image; docTR default 80% at ~10 s/image). They
remain ratchet aspirations in BENCHMARKS.md, not claimed results.
Born-digital (1.0) and invented=0 (normalize stage) targets are met
and CI-gated.

## Reversibility

Deferrals expire by their triggers; nothing here blocks Goal 4 work.
