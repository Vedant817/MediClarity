# ADR-0020: Formal deferrals for unmeasured benchmark dimensions

- Status: Accepted (deferrals with revisit triggers; amended 2026-12-12
  after the [3/7] continuation round measured items 1–2 and attempted 3–4)
- Date: 2026-12-12
- Phase/Task: Goal 3/7 suite completion record

## Context

Goal 3/7 named dimensions that were not measured in the first round. Per
gap G's rule (nothing stays "pending" without a measured result, an active
dated task, or a formal ADR deferral), each was recorded here with its
reason and trigger. The continuation round (222-report set) then measured
items 1–2 and attempted items 3–4; outcomes below supersede the originals.

## Resolution of previously deferred items

1. **Multi-patient-risk inputs — MEASURED (deferral closed).** The
   generator gained a two-patient layout mode (`multipatient`, 12 pages
   appended to the frozen set, 222 reports / 859 rows total; first-210
   ground-truth rows verified byte-identical, freeze re-hashed, regen
   byte-identical). RapidOCR full-set strict-row recall on multipatient
   pages is 0.8313 (bundled-font renders), and the **second-patient name presence recall is
   1.0 (12/12)** — both identities are visible in OCR text; no silent
   merge at the text layer. Row-level patient attribution in the
   pipeline is positional (ingest metadata), not claimed here.
   Trigger for deeper work: ingest gains a patient-identity consistency
   check, at which point attribution accuracy becomes scoreable.
2. **Patient-name/date metrics — MEASURED as presence + pipeline field.**
   OCR/text stages report patient-name and printed-date presence recall
   per type (date 1.0 everywhere; patient 0.17–1.0) and second-patient
   recall on multipatient pages. The LLM pipeline stage now also scores
   its per-lab `reportDate` field against the printed date:
   `dateFieldAccuracy` 0.475 (19/40 born-digital reports, qwen2.5:7b).
   There is deliberately no patient-name pipeline field: the extraction
   prompt forbids reproducing patient identifiers, so presence recall is
   the correct metric for names. Trigger: none for names (by design);
   date-field accuracy joins the tracked metrics in BENCHMARKS.md.
3. **OmniDocBench — MEASURED. SROIE/CORD — BLOCKED with logs.**
   OmniDocBench (15 English pages, text-block CER): docTR 0.1576 beats
   RapidOCR 0.2106 (`docs/performance/omnidocbench-results.json`),
   corroborating ADR-0018 off-suite. SROIE: full-snapshot download
   reached only 747/1662 files in ~9 min then slowed to 6–10 s/file
   (ETA >1.5 h unauthenticated), after which the HF tree API returned
   401 rate-limit errors on both snapshot resume and file listing; a
   15-pair subset runner is committed (`scripts/benchmarks/sroie_bench.py`)
   for when a token or a faster mirror is available. CORD was not
   attempted (same download class). Trigger: HF_TOKEN-backed download
   (human credential, HA queue) or an official mirror.
4. **Surya/Marker, Docling, olmOCR — ATTEMPTED, BLOCKED on this stack.**
   - Surya 0.24.1 (installed): its default inference backend spawns a
     vLLM server (`~/.cache/datalab/surya/vllm_server.lock`); the
     parent+server pair deadlocked on this Windows CPU box (both
     processes alive from 10:24 IST, zero output, lock held, killed
     manually); every later run timed out acquiring the lock
     (`filelock.Timeout`). The CPU fallback backend requires an
     external `llama-server` binary (absent; upstream binary fetch hit
     GitHub API rate limits); the mlx backend is Apple-Silicon only.
     RapidOCR on the same first-6 subset files: 24/28 strict rows in
     24.9 s — the comparison baseline Surya could not start against.
   - Docling 2.158.0 / Marker-pdf 2.2.1 / olmOCR 0.4.27: pip dry-runs
     resolve on this stack, but Docling needs multi-GB model downloads
     for its layout pipeline (its OCR backends are themselves
     RapidOCR/Tesseract/EasyOCR, so marginal lab-row OCR value over the
     measured RapidOCR is unproven), Marker shares Surya's datalab
     server runtime blocked above, and olmOCR serving needs vLLM/GPU
     or ~15 GB of 7B VLM weights on CPU. None was run to a number here;
     none is claimed discarded globally — they are discarded **here,
     on this hardware**, with the logs above.
     Trigger: a GPU runner or a prebuilt llama.cpp sidecar becomes
     available; re-screen on the ocr_compare subset before any adoption.

## Targets honesty

Suite targets (scanned F1 ≥ 0.96, photos ≥ 0.93, p95 ≤ 10 s CPU) are
**not met** by any single engine measured (best subset: VLM 92.6%
strict rows at ~55 s/image; docTR default 80% at ~10 s/image; full-set
RapidOCR scanned recall 0.725). They are not passing gates. What CI
ratchets instead, explicitly, are the measured floors (measured minus
~0.15 noise margin per type, `OCR_FLOORS` in the scorer; 0.15 not 0.10
because CI photo_lowlight measured 0.489 vs local 0.596 on identical
renders — cross-CPU ONNX variance) plus the hard
gates that are met: born-digital F1 ≥ 0.99 and invented = 0. The
aspirational targets stay recorded as the gap the docTR+VLM ensemble
must close (ADR-0018), not as claimed results.

## Reversibility

Deferrals expire by their triggers; nothing here blocks Goal 4 work.
