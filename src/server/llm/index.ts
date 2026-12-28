// P3 — Public entry point for MediClarity LLM Gateway, Grounding, Policy, and Prompt Guard.

export {
  buildJsonSchema,
  extractGroundedNumbers,
  groundExtractedLabsToOcr,
  normalizeOcrTextForGrounding,
} from "./grounding.ts";
export type { GroundedLab, GroundingFailureField } from "./grounding.ts";

export {
  LlmHttpError,
  LlmTimeoutError,
  OpenAiCompatibleClient,
  isTransientGatewayError,
  parseRetryAfterMs,
} from "./openai-compat.ts";
export type {
  OpenAiCompatibleClientOptions,
  OpenAiCompatibleEndpointConfig,
} from "./openai-compat.ts";

export {
  DisallowedPhiProviderError,
  InvalidPageCountError,
  MissingLlmRouteError,
  PROPOSED_PLAN_PAGE_BUDGETS,
  PageBudgetExceededError,
  assertPageBudget,
  assertProviderAllowed,
  estimateJobCost,
  isPhiAllowedProvider,
  resolveFallbackChain,
} from "./policy.ts";

export {
  UNTRUSTED_DOCUMENT_SYSTEM_RULE,
  detectPromptInjectionSignals,
  wrapUntrustedDocument,
} from "./prompt-guard.ts";
export type { PromptInjectionSignalResult } from "./prompt-guard.ts";

export {
  FREE_TIER_API_PRESETS,
  FreeTierFallbackClient,
  FreeTierPoolExhaustedError,
  buildFreeTierDevClient,
} from "./free-tier.ts";
export type {
  BuildFreeTierPoolConfig,
  FreeTierFallbackClientOptions,
  FreeTierPreset,
  FreeTierPresetId,
  FreeTierProviderSlot,
} from "./free-tier.ts";

export { DEFAULT_LLM_ROUTES, parseLlmRoutesYaml } from "./routes.ts";

export { LLM_TASKS, PHI_ALLOWED_GATEWAY_PROVIDERS } from "./types.ts";
export type {
  BillingPlanTier,
  EstimateJobCostInput,
  JobCostEstimate,
  JobCostRates,
  LLMTask,
  LlmClient,
  LlmCompleteRequest,
  LlmCompleteResponse,
  LlmDataClass,
  LlmJsonSchemaSpec,
  LlmMessage,
  LlmMessageRole,
  LlmProviderId,
  LlmRouteTarget,
  LlmRoutesTable,
  LlmTaskRoute,
  LlmTenantContext,
  LlmTokenUsage,
  PhiAllowedGatewayProvider,
} from "./types.ts";
