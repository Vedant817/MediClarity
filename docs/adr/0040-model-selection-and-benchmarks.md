# ADR-0040: Self-Hosted Inference Model Selection and Benchmark Grounding

- **Status:** Proposed (benchmarking real GPU targets blocked on `HA-016`)
- **Date:** 2026-12-26
- **Refs:** T3.2, `docs/performance/BENCHMARKS.md`, `docs/deploy/GPU_HOSTING.md`, `HA-016`

## Context

Production PHI inference must run on self-hosted open-weight models behind the OpenAI-compatible gateway (`AI_PROVIDER=gateway`, `vllm` primary, `ollama` secondary) or loopback `ollama`. Hosted Groq is unconditionally refused in production (`N7`).

## Decision & Evidence

1. **No fabricated benchmark claims:** As recorded in `docs/performance/BENCHMARKS.md` and `docs/adr/0036-open-ocr-interface-and-parity.md`, **no GPU vLLM end-to-end lab extraction benchmark has been measured yet** in this workspace (gated on GPU/VLM budget decision `HA-016`).
2. **Current verified defaults:**
   - Local/dev CPU default: `qwen2.5:7b` via loopback Ollama (`OLLAMA_MODEL`).
   - Gateway configuration (`config/llm-routes.yaml`): maps all 9 `LLMTask` values to primary `vllm` and secondary `ollama` with `dataClass: phi`, keeping model IDs configurable via env rather than hardcoded to an unbenchmarked weight.
3. **Candidate shortlist for `HA-016` GPU shootout (to be measured before selection):**
   - Extraction (`extract`, `enrich`): `Qwen2.5-7B-Instruct` / `Qwen2.5-14B-Instruct` (JSON-schema constrained decoding + Devanagari support).
   - Summary/chat/translate: `Qwen2.5-7B/14B-Instruct` or `Llama-3.1-8B-Instruct` / `MedGemma` (note: MedGemma HAI-DEF license review required before commercial use per ADR-0014).
   - Selection gate: exact numeric value F1, `invented_reference_range = 0`, `invented_loinc = 0`, Hindi/English latency p95, and VRAM fit on L4/A10G 24GB vs L40S 48GB (`docs/deploy/GPU_HOSTING.md`).

## Consequences

- Runtime stays model-agnostic behind `OpenAiCompatibleClient` and `config/llm-routes.yaml`.
- Updating production default weights requires appending measured eval JSON + updating this ADR once `HA-016` provisions GPU runner access.
