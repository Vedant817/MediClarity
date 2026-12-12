# ADR-0018: OCR stack - pdf.js first, docTR for scans/photos, VLM escalation

- Status: Accepted
- Date: 2026-12-12
- Phase/Task: P3 OCR (Goal 3/7 suite 2)

## Context

Measured on MediClarity-IN (210 synthetic reports, 776 printed rows, 10
Indian lab layout families, 13 input types) plus engine screening:

- Born-digital PDFs: pdf.js text layer scores F1 1.0 (strict rows) —
  nothing beats extracting the embedded text.
- Scanned/photo inputs need real OCR. On a 17-report/81-row subset
  (every 10th image-bearing report), strict-row pass (printed name AND
  bounded value AND unit present):
  - RapidOCR (PP-OCR ONNX): 59/81 (72.8%), ~5.4 s/image CPU
  - docTR (python-doctr + torch CPU): 65/81 (80.2%), ~9.6 s/image
  - Ollama qwen2.5vl:7b (transcribe prompt): 75/81 (92.6%), ~55 s/image
  - Tesseract.js (prior bench:ocr, different page): F1 0.837 with
    digit corruption (`10^3/uL` → `1043/ul`, `5.6` → `56`) — unsafe.
  - PaddleOCR: does not build on this Python 3.14 stack
    (meson requires GCC ≥ 8.4; no wheel path) — discarded here.

Full-set RapidOCR on the 170 non-born-digital reports (corrected scorer): strict-row recall 0–0.87 by input type (scanned 0.7125; photo types 0–0.81, crop 0 — edges truncated); precision is unmeasurable in text/OCR stages and reported null — detection/recall is the bottleneck.

## Decision

1. **Born-digital:** pdf.js text layer first (unchanged). It is free,
   instant, and measured perfect on this suite.
2. **Scanned/photo default:** docTR — best balanced accuracy/speed on
   CPU within sight of the p95 ≤ 10 s target. Runs as a Python sidecar
   in the async ingest job (not the sync request path).
3. **Accuracy escalation:** local VLM (qwen2.5vl:7b) for low-confidence
   pages in the async job — it is the accuracy winner (92.6% strict
   subset, incl. crop/WhatsApp cases where classical OCR collapses)
   but ~55 s/image on CPU disqualifies it as the sync default.
4. **RapidOCR** stays as the fast fallback/screening engine in the
   bench stack (and where its ONNX footprint fits deployment better).
5. **Tesseract** stays discarded as primary (digit corruption).
   **PaddleOCR** discarded on this stack (build failure, recorded);
   revisit on a Python 3.12 venv. Surya/Marker, Docling, olmOCR were
   not evaluated this round (torch-heavy beyond docTR; the VLM covers
   the modern-stack slot) — Goal 4 candidates, not silently skipped.
6. Until the async wiring lands, Mistral OCR remains the transitional
   production path for scanned inputs (documented in DATA_FLOW_POLICY;
   account currently 402/unavailable, so scanned uploads depend on the
   text layer or fail loudly — never silently).

## Alternatives considered

1. VLM-everything — why not: 55 s/image CPU breaks the p95 ≤ 10 s
   target by ~5×; accuracy crown acknowledged via the escalation path.
2. RapidOCR-everything — why not: 73% strict subset and 0–0.87 (corrected scorer; crop 0)
   full-set photo recall leave too many rows unread; docTR buys
   +8 points for +4 s/image.
3. Stay Mistral-only — why not: unavailable (402, no paid plan) and
   sends PHI off-box; the goal requires the open path to win on its own.

## Trade-offs

docTR brings a torch CPU runtime (~1 GB class footprint) as a sidecar —
operational weight the Node-only stack did not have. It earns its place
only inside the async job; the sync wedge path (born-digital) is
unaffected. Photo targets (F1 ≥ 0.93) are NOT met by any single engine
measured here — the honest gap is recorded in BENCHMARKS.md with the
ensemble/escalation path as the way to close it.

## Reversibility

The sidecar boundary keeps this reversible: engines sit behind the OCR
provider interface; swapping docTR for a future winner is a sidecar
config change, no route changes.

## Follow-ups

- Wire docTR sidecar + VLM escalation into the async ingest job (P3).
- Revisit PaddleOCR on a Python 3.12 venv; evaluate Surya/Docling.
- FUNSD public CER scores recorded in BENCHMARKS.md (suite 2).

Amendment (2026-12-12, [3/7] continuation): Surya 0.24.1 was attempted
and blocked on this Windows CPU stack (vLLM-server spawn deadlock +
stale lock; llama.cpp fallback needs an external `llama-server`
binary; mlx is Apple-Silicon only — logs in ADR-0020). Docling/Marker/
olmOCR likewise not run to a number here (model-download/server/GPU
blockers, dry-run logs in ADR-0020). OmniDocBench text-block CER
(docTR 0.1576 < RapidOCR 0.2106, 15 imgs) corroborates the docTR
default off-suite. The decision above is unchanged. Cloud screening (2026-12-12,
GitHub runners, 90-row subset): PaddleOCR 2.10 = 79/90, Docling =
76/90 (deterministic x3) - both ahead of docTR's measured 65/81 on
the older 81-row subset (denominators differ; see BENCHMARKS).
P3 wiring must re-screen Docling/PaddleOCR on the full set in cloud
CI before changing the default from docTR.
