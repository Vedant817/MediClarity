// P3 T3.1 / T3.9 — Shared types and constants for the self-hosted LLM gateway.
//
// Keeps task names aligned with src/lib/llm.ts (`LLMTask`) so callers can
// migrate incrementally behind `LlmClient` without changing task identifiers.

export const LLM_TASKS = [
  "extract",
  "enrich",
  "summary",
  "visualize",
  "chat",
  "triage",
  "translate",
  "scheduler",
  "follow-up",
] as const;

export type LLMTask = (typeof LLM_TASKS)[number];

export type LlmDataClass = "phi" | "synthetic" | "public";

export type LlmProviderId = "gateway" | "vllm" | "ollama" | "groq" | "fixture";

/**
 * Providers permitted to handle PHI (`dataClass === "phi"`).
 * Groq is explicitly excluded (hosted third-party inference).
 */
export const PHI_ALLOWED_GATEWAY_PROVIDERS = [
  "gateway",
  "vllm",
  "ollama",
  "fixture",
] as const satisfies readonly LlmProviderId[];

export type PhiAllowedGatewayProvider = (typeof PHI_ALLOWED_GATEWAY_PROVIDERS)[number];

export type LlmMessageRole = "system" | "user" | "assistant";

export interface LlmMessage {
  role: LlmMessageRole;
  content: string;
}

export interface LlmJsonSchemaSpec {
  name: string;
  schema: Record<string, unknown>;
  strict?: boolean;
}

export type BillingPlanTier = "free" | "pro" | "lab";

export interface LlmTenantContext {
  orgId?: string;
  userId?: string;
  dataClass: LlmDataClass;
  plan?: BillingPlanTier;
}

export interface LlmCompleteRequest {
  task: LLMTask;
  messages: LlmMessage[];
  schema?: LlmJsonSchemaSpec | Record<string, unknown>;
  model?: string;
  maxTokens?: number;
  temperature?: number;
  seed?: number;
  timeoutMs?: number;
  tenantCtx: LlmTenantContext;
  signal?: AbortSignal;
}

export interface LlmTokenUsage {
  inputTokens: number | null;
  outputTokens: number | null;
  totalTokens: number | null;
}

export interface LlmCompleteResponse {
  content: string;
  model: string;
  provider: LlmProviderId;
  usage: LlmTokenUsage;
  latencyMs: number;
  finishReason?: string | null;
  usedFallback?: boolean;
}

export interface LlmClient {
  complete(request: LlmCompleteRequest): Promise<LlmCompleteResponse>;
}

export interface LlmRouteTarget {
  provider: LlmProviderId;
  model: string;
  baseUrl?: string;
}

export interface LlmTaskRoute {
  task: LLMTask;
  dataClass: LlmDataClass;
  maxTokens: number;
  temperature: number;
  timeoutMs: number;
  primary: LlmRouteTarget;
  secondary?: LlmRouteTarget;
}

export type LlmRoutesTable = Partial<Record<LLMTask, LlmTaskRoute>>;

export interface JobCostRates {
  inputPerMTokUsd?: number | null;
  outputPerMTokUsd?: number | null;
  ocrPerPageUsd?: number | null;
  gpuUsdPerHour?: number | null;
}

export interface EstimateJobCostInput {
  inputTokens?: number | null;
  outputTokens?: number | null;
  ocrPages?: number | null;
  gpuSeconds?: number | null;
  rates?: JobCostRates | null;
}

export interface JobCostEstimate {
  llmCostUsdMicro: number | null;
  ocrCostUsdMicro: number | null;
  gpuCostUsdMicro: number | null;
  /** Null whenever rates are unconfigured for any active component (unknown != 0). */
  totalCostUsdMicro: number | null;
  unconfiguredComponents: ("llm" | "ocr" | "gpu")[];
}
