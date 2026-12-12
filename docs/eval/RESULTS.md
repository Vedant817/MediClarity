# MediClarity-IN benchmark results

Public-facing summary of the MediClarity-IN lab extraction & OCR benchmark
(Goal 3/7). Full machine-readable artifacts: `eval/heldout/manifest.json`,
`scripts/benchmarks/ml-bench-results.json`, `docs/performance/BENCHMARKS.md`.
Every number below names its stage, input types, and sample size — where a
stage was not run, it says so instead of implying a score.

## Suite design

- **210 reports, 776 printed rows**, 10 Indian lab layout families
  (Thyrocare/Dr Lal/Metropolis/Agilus/Apollo/Redcliffe/Tata 1mg/Healthians/
  hospital LIS/small local lab styles), deterministic generator
  (`scripts/benchmarks/medi_in_generate.py`, seed 20261211).
- **Input types:** born-digital PDF (40), scanned PDF (40), phone photos
  (skew/blur/glare/shadow/low-light/crumpled/WhatsApp-compressed/crop,
  12 each), multi-page (12), Hindi-mixed (12), handwritten annotations (10).
- **Held-out discipline:** frozen by sha256 (`eval/heldout/FROZEN.json`),
  never tuned against; dev set (7 reports) is frozen separately.
- **Stages:** pdf.js text layer → OCR (RapidOCR/docTR/VLM) → LLM extraction
  (self-hosted Ollama) → deterministic normalization (curated analyte
  table; no invented ranges/codes — invented = 0 is a hard gate).

## Headline results (this machine, CPU)

| Stage                                     | Input                  | Result                                                                                                                        |
| ----------------------------------------- | ---------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| pdf.js text layer                         | born-digital (40)      | strict-row F1 **1.0**                                                                                                         |
| normalization (deterministic)             | all 210                | F1 **1.0**, flag accuracy 1.0, invented 0                                                                                     |
| LLM extraction, local qwen2.5:7b          | born-digital text (40) | P 0.958 / R 0.450 / F1 0.613, value-exact 0.985, invented 3 rows + 3 ranges, p95 44.9 s                                       |
| LLM extraction, local qwen2.5:7b          | dev golden (7)         | pinned 22–23/23, rows 53–54/55, ~29 s/report                                                                                  |
| LLM extraction, local qwen2.5:14b         | dev golden (1 report)  | 4/4 rows, **454 s** — accurate but hardware-infeasible here                                                                   |
| OCR RapidOCR (full set, corrected scorer) | scanned/photos         | strict-row recall 0–0.87 by input type (scanned 0.725; crop 0 - edges truncated); precision unmeasurable in this stage (null) |

Targets vs measured: born-digital ≥ 0.99 ✓ (1.0); scanned ≥ 0.96 and
photos ≥ 0.93 ✗ — no single CPU OCR engine measured reaches them yet
(see engine table); invented = 0 is gated in normalization and violated
by the local LLM stage (3 rows on born-digital), which is exactly what
the guard + ratchet exist to catch.

## OCR engine comparison (subset: every 10th image report, 81 rows)

| Engine                           | Strict rows       | Latency/image |
| -------------------------------- | ----------------- | ------------- |
| RapidOCR (PP-OCR ONNX)           | 59/81 (72.8%)     | ~5.4 s        |
| docTR (torch CPU)                | 65/81 (80.2%)     | ~9.6 s        |
| Ollama qwen2.5vl:7b (transcribe) | **75/81 (92.6%)** | ~55 s         |

Adopted stack (ADR-0018): pdf.js for born-digital; docTR as the
scanned/photo default in the async job; VLM as accuracy escalation for
low-confidence pages; RapidOCR as fast fallback. Tesseract discarded
(digit corruption). PaddleOCR does not build on Python 3.14 here
(recorded). FUNSD public-benchmark CER: see BENCHMARKS.md.

## Reproduce

```bash
python -m venv %TEMP%\opencode\ml-venv
%TEMP%\opencode\ml-venv\Scripts\pip install -r scripts/benchmarks/requirements-ml.txt
set MEDI_IN_PYTHON=%TEMP%\opencode\ml-venv\Scripts\python.exe   # OCR sidecar python
# LLM stage additionally needs a running local Ollama with qwen2.5:7b
# (ollama serve; ollama pull qwen2.5:7b) - PHI never leaves loopback.
%TEMP%\opencode\ml-venv\Scripts\python scripts/benchmarks/medi_in_generate.py --count 210
npm run bench:medi-in -- --stage text,normalize,ocr,llm
npm run eval            # dev golden set (CI gate)
```

Notes: first OCR run downloads engine models (RapidOCR weights via pip
package, docTR weights, Whisper/Piper for ml_bench.py) into the user cache;
FUNSD data downloads once via `huggingface_hub.snapshot_download(
"nielsr/funsd", repo_type="dataset")` (needs network + huggingface_hub).
Torch CPU wheel comes from the extra index pinned in requirements-ml.txt.

CI ratchet (`medi-in` job): regenerates the set and fails on
born-digital F1 < 0.99 or any invented value/range/code in normalization.
