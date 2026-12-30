// P3 — Public entry point for MediClarity LLM Gateway, Grounding, Policy, and Prompt Guard.

export { buildJsonSchema, groundExtractedLabsToOcr } from "./grounding.ts";

export { LlmHttpError, LlmTimeoutError, OpenAiCompatibleClient } from "./openai-compat.ts";

export {
  DisallowedPhiProviderError,
  InvalidPageCountError,
  PROPOSED_PLAN_PAGE_BUDGETS,
  PageBudgetExceededError,
  assertPageBudget,
  assertProviderAllowed,
  estimateJobCost,
  resolveFallbackChain,
} from "./policy.ts";

export {
  UNTRUSTED_DOCUMENT_SYSTEM_RULE,
  detectPromptInjectionSignals,
  wrapUntrustedDocument,
} from "./prompt-guard.ts";

export {
  FREE_TIER_API_PRESETS,
  FreeTierFallbackClient,
  FreeTierPoolExhaustedError,
  buildFreeTierDevClient,
} from "./free-tier.ts";

export { DEFAULT_LLM_ROUTES, parseLlmRoutesYaml } from "./routes.ts";

export { PHI_ALLOWED_GATEWAY_PROVIDERS } from "./types.ts";
export type { LlmMessage, LlmRoutesTable } from "./types.ts";
