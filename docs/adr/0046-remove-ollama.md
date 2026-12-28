# ADR-0046: Remove Ollama from Runtime, Dependencies, and Config

- **Status:** Accepted (2026-12-29)
- **Deciders:** Vedant Mahajan (founder)

## Context

Local Ollama weights are not installed on the development laptop (RTX 4050, 6 GB VRAM; see ADR-0021), and MediClarity is deployed on Vercel (with Groq free tier under ADR-0045 for pre-release) plus a future India-region self-hosted OpenAI-compatible gateway (`vLLM` / `LiteLLM`, `HA-016`) for regulated production PHI. Keeping `@langchain/ollama`, `OLLAMA_BASE_URL`, `OLLAMA_MODEL`, the `ollama` Compose service, and Ollama code branches added unused dependency weight, misdirected defaults, and confusion on Vercel/local environments.

## Decision

1. Remove `@langchain/ollama` from `package.json` / `package-lock.json` and remove `tests/benchmarks/ollama-extraction.mjs` and the `bench:ollama` script.
2. Remove `ollama` from `PHI_ALLOWED_PROVIDERS`, `src/lib/env.ts`, `src/lib/llm.ts`, `src/lib/provider-health.ts`, `src/server/llm/{types,routes}.ts`, `config/llm-routes.yaml`, `deploy/compose/*`, `deploy/k8s/configmap.yaml`, `deploy/env/*.env.example`, `.env.example`, and `.github/workflows/ci.yml`.
3. Set `AI_PROVIDER=gateway` as the default self-hosted provider (`LLM_GATEWAY_BASE_URL`, `LLM_GATEWAY_MODEL`, optional `LLM_GATEWAY_FALLBACK_BASE_URL`). Regulated production PHI stays strictly on `gateway`; limited pre-release on Vercel uses `AI_PROVIDER=groq` behind the double opt-in and automatic in-memory `scrubForExternalApi` PII scrubbing (ADR-0045).
4. Leave historical benchmark numbers and earlier ADRs intact as historical records (N9); this ADR records the removal going forward.

## Consequences

- Fewer runtime dependencies and zero local-model setup assumptions.
- Production `provider-health.ts` now checks `groq` readiness when both ADR-0045 pre-release opt-in flags are enabled (while still reporting `provider_refused_in_production:groq` when either flag is absent).
- Anyone running self-hosted inference points `AI_PROVIDER=gateway` at an OpenAI-compatible vLLM/LiteLLM server rather than Ollama.
