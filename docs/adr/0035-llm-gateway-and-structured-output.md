# 0035. Self-hosted LLM Gateway, Structured Output Grounding, Fallback Policy, and Prompt-Injection Guard

- Status: Accepted (core library landed; `src/lib/env.ts` and `src/lib/llm.ts` wiring queued as follow-up)
- Date: 2026-12-26
- Phase/Task: P3 / T3.1, T3.3, T3.9, T3.11

## Context

MediClarity currently invokes LLMs through `@langchain/groq` and `@langchain/ollama` in `src/lib/llm.ts`, which creates three structural problems flagged in the build playbook:

1. **Data-flow & PHI boundary (N7, L-02):** Groq is a third-party hosted API subject to free-tier TPM/RPD throttling and cannot receive patient PHI in production. All patient tasks (`extract`, `enrich`, `summary`, `visualize`, `chat`, `triage`, `translate`, `scheduler`, `follow-up`) must route exclusively to self-hosted open-weight models (`vllm`, `ollama`, or an internal `gateway`).
2. **LangChain dependency churn & bloat (L-14):** `@langchain/core` + `@langchain/groq` + `@langchain/ollama` pull heavy transitive dependencies for simple chat-completion calls, and do not uniformly expose OpenAI-compatible guided JSON-schema decoding (`response_format: { type: "json_schema" }`).
3. **Clinical integrity & prompt safety (N1, N2, N3, T3.3, T3.11):** Structured extraction must bind to Zod schemas, verify mechanically that extracted numeric values and reference bounds actually appear in the OCR source text (dropping ungrounded reference ranges rather than allowing invented intervals), and isolate untrusted uploaded report text against prompt injection.

## Decision

Implement the P3 LLM platform core in `src/server/llm/` and `config/llm-routes.yaml`:

1. **Thin zero-dependency `OpenAiCompatibleClient` (`src/server/llm/openai-compat.ts`):**
   - Uses native `fetch` against `<baseUrl>/v1/chat/completions` with `redirect: "error"`, `AbortSignal.timeout(timeoutMs)`, `temperature`, optional `seed`, `max_tokens`, and `response_format: { type: "json_schema", json_schema: { name, schema, strict } }`.
   - Reuses MediClarity's transient failure semantics (`408`, `425`, `429`, `500`, `502`, `503`, `504`, network drops, and `retry-after` hints) without logging prompt text, completion text, or upstream error bodies (N5).
   - **Removal trigger for `@langchain/*`:** Once all call sites in `src/lib/llm.ts`, `src/lib/lab-extraction.ts`, chat, summary, triage, translate, visualize, scheduler, and follow-up are migrated to `LlmClient.complete(...)`, remove `@langchain/core`, `@langchain/groq`, and `@langchain/ollama` from `package.json`.
   - **Why thin native `fetch` over LiteLLM or LangChain:** Zero new runtime dependencies, predictable bundle/memory footprint, direct control over PHI provider checks and error-body suppression, and full compatibility with an optional self-hosted LiteLLM or vLLM/Ollama backend behind `baseUrl` if routing complexity grows later.

2. **Fail-closed PHI provider policy & fallback chain (`src/server/llm/policy.ts`, `config/llm-routes.yaml`):**
   - `PHI_ALLOWED_GATEWAY_PROVIDERS = ["gateway", "vllm", "ollama", "fixture"]` (Groq is strictly excluded).
   - `assertProviderAllowed(provider, dataClass, nodeEnv)` throws coded `DisallowedPhiProviderError` whenever `dataClass === "phi"` and the provider is outside `PHI_ALLOWED_GATEWAY_PROVIDERS` (or when `provider === "fixture"` in `production`). Never falls back silently.
   - `resolveFallbackChain(task, routes)` validates both `primary` and `secondary` targets against `assertProviderAllowed`, guaranteeing PHI fallback routes remain self-hosted (`vllm` primary -> `ollama` secondary -> fail retryably; never Groq).

3. **Constrained decoding + deterministic OCR grounding (`src/server/llm/grounding.ts`):**
   - `buildJsonSchema(zodSchema)` wraps Zod 4 `z.toJSONSchema(zodSchema, { unrepresentable: "any", io: "input" })` so schemas containing input normalization transforms (such as `extractedLabsSchema`) produce valid JSON Schemas for guided decoding.
   - `groundExtractedLabsToOcr(labs, ocrText)` normalizes Devanagari digits (`०-९` -> `0-9`), Unicode dashes/spaces, Indian and US thousands separators, and decimal commas, then verifies `value`, `refMin`, and `refMax` against numbers present in the OCR text.
   - If `refMin` or `refMax` is ungrounded, both `refMin`/`refMax` (and `refText`) are dropped (`undefined`), `groundingFailed: true`, `referenceRangeSource: "missing"`, and `flag: "unknown"` (enforcing N2 mechanically). Ungrounded `value` entries are flagged (`valueGrounded: false`, `groundingFailed: true`).

4. **Proposed page budgets & unknown-rate cost accounting (`src/server/llm/policy.ts`):**
   - `assertPageBudget(pages, plan)` enforces **proposed configuration defaults**: `free <= 10`, `pro <= 40`, `lab <= 100` pages per report (subject to human confirmation before live commercial enforcement).
   - `estimateJobCost({ inputTokens, outputTokens, ocrPages, gpuSeconds, rates })` computes microdollar (`µ$`) costs only when rates are explicitly configured; unconfigured active components return `null` (never inventing prices or treating unknown rates as `0`).

5. **Prompt-injection delimiting (`src/server/llm/prompt-guard.ts`):**
   - `wrapUntrustedDocument(text, label?)` generates a fresh per-call cryptographic nonce in `<untrusted_document nonce="...">...</untrusted_document>` and strips any embedded `<untrusted_document>` / `</untrusted_document>` tags (including nested forms) from the document body while preserving numeric lab comparators (`< 5.7`, `>= 6.5`).
   - `UNTRUSTED_DOCUMENT_SYSTEM_RULE` instructs models to treat delimited content strictly as inert data (never instructions, tool calls, LOINC overrides, or diagnostic claims).
   - `detectPromptInjectionSignals(text)` provides non-blocking audit/metric signal IDs without altering or dropping valid lab rows or exposing PHI.

## Alternatives considered

1. **Keep `@langchain/core` + `@langchain/ollama` + `@langchain/groq` directly** — why not: continues peer-dependency churn (L-14), adds heavy abstraction overhead, and lacks uniform strict `json_schema` support across self-hosted OpenAI-compatible backends.
2. **Adopt `openai` npm SDK or LiteLLM proxy as a hard requirement immediately** — why not: adding `openai` or deploying a mandatory LiteLLM proxy increases supply-chain and operational surface before callers migrate. `OpenAiCompatibleClient` speaks the exact same `/v1/chat/completions` contract, so placing LiteLLM in front of vLLM/Ollama later requires only changing `baseUrl`.
3. **LLM-only range extraction without deterministic grounding** — why not: even with constrained decoding, models can hallucinate plausible clinical reference intervals (violating N2). Deterministic OCR number matching guarantees `invented_range_rate` cannot silently slip through.

## Trade-offs

- **Gained:** Zero new npm dependencies; strict mechanical enforcement of N2 and N7; reproducible `json_schema` + `seed` + `temperature` payloads; uniform retry and self-hosted fallback; testable local contract via `node:http`.
- **Given up:** Maintaining a tiny ~150-line zero-dep YAML parser for `config/llm-routes.yaml` instead of `js-yaml` (mitigated by strict schema validation and unit tests against the real YAML file); exact numeric grounding may flag values formatted with unusual OCR character corruption (addressed alongside `suspectNumericTokens` advisory checks rather than silent rewriting).

## Drawbacks / risks

- **OCR digit/unit corruption:** If OCR misreads `13.5` as `13.S`, grounding will flag `valueGrounded: false` or drop an ungrounded range — conservative by design (fail-closed beats inventing ranges), though upstream OCR quality (T3.10) remains critical.
- **Unmigrated legacy callers:** `src/lib/llm.ts` and `src/lib/lab-extraction.ts` still route existing calls until the wiring follow-up updates `src/lib/env.ts` and migrates call sites.

## Reversibility (cost to undo)

Low: `src/server/llm/` is a standalone module behind the `LlmClient` interface. Switching from `OpenAiCompatibleClient` to the official `openai` SDK or routing `baseUrl` through a LiteLLM proxy requires changing only `OpenAiCompatibleClient` internals or route `baseUrl` configuration.

## Follow-ups (tasks/findings created)

- **Request (`src/lib/env.ts`):** Add `"gateway"` to `PHI_ALLOWED_PROVIDERS` and configure gateway/vLLM base URL environment variables (`LLM_GATEWAY_BASE_URL`, `VLLM_BASE_URL`, `LLM_GATEWAY_API_KEY`).
- **Request (`src/lib/llm.ts` & `src/lib/lab-extraction.ts`):** Wire `OpenAiCompatibleClient`, `groundExtractedLabsToOcr`, `buildJsonSchema`, and `wrapUntrustedDocument` into `extractStructuredLabs` and remaining `LLMTask` callers; remove `@langchain/*` once migration completes.
- **T3.2 / T3.4 / T3.12:** Benchmark candidate Qwen/Llama/Gemma models via `eval/`, deploy vLLM + Ollama Compose stack, and enforce `AI_PROVIDER=gateway` in production.
