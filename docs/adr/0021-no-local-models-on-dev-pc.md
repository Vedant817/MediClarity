# ADR-0021: No local model execution on the developer PC

- Status: Accepted
- Date: 2026-12-12
- Phase/Task: Binding constraint for Goals 3/7–7/7 (Vedant override)

## Context

On 2026-12-12 Vedant issued a hard override: **no local ML/LLM/OCR/STT/TTS
model may be installed, downloaded, or run on this PC** — no Ollama,
llama.cpp, vLLM, PaddleOCR, Surya, docTR, RapidOCR, olmOCR, Whisper,
Piper, Sherpa, Kokoro, or similar local inference. This supersedes the
local-execution parts of earlier benchmark work (gap B self-hosted PHI
default, ADR-0018 sidecar defaults, ADR-0019 local model choice) as
_runnable-on-this-PC_ plans; the measurements already committed remain
historical evidence and are not rewritten.

## Decision

1. All AI/OCR/extraction/voice work runs on **hosted/cloud APIs**
   (free-tier where possible) or **lightweight deterministic non-ML
   paths** (pdf.js text layer, rule-based parsers, curated tables).
2. Cloud CI runners (GitHub Actions) are hosted infrastructure, not
   this PC: the `medi-in` CI ratchet running RapidOCR there is
   unaffected.
3. No local ML venvs, model downloads, or inference servers on this
   PC. Cleaned up 2026-12-12: Ollama stopped; `paddle-venv` and
   `ml-venv` removed; Hugging Face / docTR / datalab caches removed.
   (PaddleOCR screening was stopped at install time — no inference
   ran; it is recorded as not measured, not as discarded.)
4. Benchmarks that inherently need local execution are either run in
   CI/cloud or formally deferred as externally blocked (ADR-0020
   pattern), never silently skipped.

## Consequences

- `bench:medi-in --stage ocr/llm`, `bench:ollama`, `bench:models`
  (local paths) cannot run on this PC anymore; CI covers the OCR
  ratchet, and hosted-model accuracy comparisons (opt-in, synthetic
  only) remain available via cloud APIs.
- PHI policy is unchanged and now stronger in effect: no PHI-bearing
  inference happens on this PC at all; hosted paths stay behind the
  existing synthetic/staging opt-in gate (`src/lib/llm.ts`).
- ADR-0018's docTR/VLM sidecar remains the documented target stack
  for whatever machine hosts production inference — off this PC.

## Reversibility

Reversible only by a new ADR superseding this one (Vedant decision).
