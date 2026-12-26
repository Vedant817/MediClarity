// P5 T5.4 — LLM observability on OTel GenAI semantic conventions.
//
// Every model call gets one span with the model, task, prompt version, token
// usage and latency. What is deliberately absent is content: prompts and
// completions are never recorded, in any environment. The playbook allows
// content capture only for synthetic eval runs; even there it would carry PHI
// that a regex cannot reliably find, so this implementation fails closed and
// records that decision in the ledger.
//
// Prompt versions are kept in git, next to the prompts they describe, and are
// passed to the span as attributes. Bump a version whenever its prompt changes.
import type { LLMTask } from "./llm.ts";
import { recordMetric } from "./telemetry.ts";
import { recordLlmUsage } from "./llm-usage.ts";
import { withSpan } from "./telemetry.ts";

/** Prompt version per task. Kept in git as the source of truth. */
export const PROMPT_VERSIONS: Record<LLMTask, string> = {
  extract: "extract-v1",
  enrich: "enrich-v1",
  summary: "summary-v1",
  visualize: "visualize-v1",
  chat: "chat-v1",
  triage: "triage-v1",
  translate: "translate-v1",
  scheduler: "scheduler-v1",
  "follow-up": "follow-up-v1",
};

export type LlmTraceMeta = { task: string; model: string; promptVersion: string };

type Invokable = { invoke(input: unknown): Promise<{ content: string }> };

/**
 * The only attributes a model span carries. Content-bearing fields on the meta
 * object are ignored by construction (this function reads named fields only).
 */
export function llmSpanAttributes(meta: LlmTraceMeta): Record<string, string> {
  return {
    "gen_ai.operation.name": "chat",
    "gen_ai.request.model": meta.model,
    "mediclarity.llm.task": meta.task,
    "mediclarity.prompt.version": meta.promptVersion,
  };
}

/**
 * Token usage from a LangChain-style response. Reads only the usage metadata:
 * the content of the response is never touched.
 */
export function llmUsageAttributes(response: unknown): Record<string, number> {
  const usage = (
    response as { usage_metadata?: { input_tokens?: unknown; output_tokens?: unknown } }
  )?.usage_metadata;
  const out: Record<string, number> = {};
  if (typeof usage?.input_tokens === "number" && Number.isFinite(usage.input_tokens)) {
    out["gen_ai.usage.input_tokens"] = usage.input_tokens;
  }
  if (typeof usage?.output_tokens === "number" && Number.isFinite(usage.output_tokens)) {
    out["gen_ai.usage.output_tokens"] = usage.output_tokens;
  }
  return out;
}

/**
 * Wrap a chat model so every `invoke` is one span. The returned object keeps
 * the model's `invoke` contract; the span records metadata only.
 */
export function withLlmTrace<T extends Invokable>(model: T, meta: LlmTraceMeta): T {
  const traced = {
    async invoke(input: unknown) {
      return withSpan(`chat ${meta.model}`, llmSpanAttributes(meta), async (span) => {
        const response = await model.invoke(input);
        const usage = llmUsageAttributes(response);
        for (const [key, value] of Object.entries(usage)) span.setAttribute(key, value);
        if (usage["gen_ai.usage.input_tokens"] !== undefined) {
          recordMetric("mediclarity.llm.tokens", usage["gen_ai.usage.input_tokens"], {
            "gen_ai.request.model": meta.model,
            "gen_ai.token.type": "input",
          });
        }
        if (usage["gen_ai.usage.output_tokens"] !== undefined) {
          recordMetric("mediclarity.llm.tokens", usage["gen_ai.usage.output_tokens"], {
            "gen_ai.request.model": meta.model,
            "gen_ai.token.type": "output",
          });
        }
        // T5.8 cost ledger: fire-and-forget, fail-soft inside.
        void recordLlmUsage(meta, response);
        return response;
      });
    },
  };
  return traced as T;
}
