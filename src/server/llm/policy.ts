// P3 T3.1 / T3.9 / T3.12 — Gateway policy, fallback chain, page budgets, and cost accounting.
//
// Enforces N7 (PHI stays on self-hosted/allowed providers, never Groq) fail-closed
// at call time, resolves secondary self-hosted fallback chains, checks proposed
// per-plan page budgets, and estimates job cost without ever inventing rates.
import {
  PHI_ALLOWED_GATEWAY_PROVIDERS,
  type BillingPlanTier,
  type EstimateJobCostInput,
  type JobCostEstimate,
  type LLMTask,
  type LlmDataClass,
  type LlmProviderId,
  type LlmRouteTarget,
  type LlmRoutesTable,
  type PhiAllowedGatewayProvider,
} from "./types.ts";

const PHI_ALLOWED_SET: ReadonlySet<string> = new Set<string>(PHI_ALLOWED_GATEWAY_PROVIDERS);

/**
 * Proposed per-report page limits by plan tier (T3.9).
 * Marked explicitly as proposed config defaults pending human validation.
 */
export const PROPOSED_PLAN_PAGE_BUDGETS: Readonly<Record<BillingPlanTier, number>> = {
  free: 10,
  pro: 40,
  lab: 100,
};

export class DisallowedPhiProviderError extends Error {
  readonly code = "DISALLOWED_PHI_PROVIDER" as const;
  readonly provider: string;
  readonly dataClass: LlmDataClass;
  readonly nodeEnv?: string;

  constructor(provider: string, dataClass: LlmDataClass, nodeEnv?: string, reason?: string) {
    super(
      reason ??
        `Refusing provider "${provider}" for dataClass "${dataClass}"` +
          (nodeEnv ? ` (NODE_ENV=${nodeEnv})` : "") +
          ": PHI may only route to self-hosted gateway providers.",
    );
    this.name = "DisallowedPhiProviderError";
    this.provider = provider;
    this.dataClass = dataClass;
    this.nodeEnv = nodeEnv;
  }
}

export class MissingLlmRouteError extends Error {
  readonly code = "MISSING_LLM_ROUTE" as const;
  readonly task: LLMTask;

  constructor(task: LLMTask) {
    super(`No LLM route configured for task "${task}"`);
    this.name = "MissingLlmRouteError";
    this.task = task;
  }
}

export class PageBudgetExceededError extends Error {
  readonly code = "PAGE_BUDGET_EXCEEDED" as const;
  readonly pages: number;
  readonly limit: number;
  readonly plan: BillingPlanTier;

  constructor(pages: number, limit: number, plan: BillingPlanTier) {
    super(`Report page count (${pages}) exceeds proposed ${plan} plan limit (${limit} pages)`);
    this.name = "PageBudgetExceededError";
    this.pages = pages;
    this.limit = limit;
    this.plan = plan;
  }
}

export class InvalidPageCountError extends Error {
  readonly code = "INVALID_PAGE_COUNT" as const;
  readonly pages: number;

  constructor(pages: number) {
    super(`Report page count must be a positive integer (received ${String(pages)})`);
    this.name = "InvalidPageCountError";
    this.pages = pages;
  }
}

export function isPhiAllowedProvider(provider: string): provider is PhiAllowedGatewayProvider {
  return PHI_ALLOWED_SET.has(provider);
}

/**
 * Fail-closed gate for provider selection.
 * Never falls back silently when `dataClass === "phi"`.
 * Also refuses `"fixture"` when `nodeEnv === "production"`.
 */
export function assertProviderAllowed(
  provider: LlmProviderId | string,
  dataClass: LlmDataClass,
  nodeEnv?: string,
): void {
  const normalizedProvider = String(provider).trim().toLowerCase();
  const normalizedEnv = nodeEnv?.trim().toLowerCase();

  if (normalizedEnv === "production" && normalizedProvider === "fixture") {
    throw new DisallowedPhiProviderError(
      normalizedProvider,
      dataClass,
      normalizedEnv,
      'Refusing "fixture" provider in production environment.',
    );
  }

  if (dataClass === "phi" && !isPhiAllowedProvider(normalizedProvider)) {
    throw new DisallowedPhiProviderError(normalizedProvider, dataClass, normalizedEnv);
  }
}

/**
 * Resolve the ordered target chain (`[primary, secondary?]`) for a task.
 * Guarantees every target in the chain is allowed for the effective `dataClass`
 * (never allows Groq or any non-PHI provider on a PHI route or fallback).
 */
export function resolveFallbackChain(
  task: LLMTask,
  routes: LlmRoutesTable,
  options?: { dataClass?: LlmDataClass; nodeEnv?: string },
): LlmRouteTarget[] {
  const route = routes[task];
  if (!route) {
    throw new MissingLlmRouteError(task);
  }

  // Never allow a caller to downgrade a PHI-configured route to synthetic/public.
  const effectiveDataClass: LlmDataClass =
    route.dataClass === "phi" || options?.dataClass === "phi"
      ? "phi"
      : (options?.dataClass ?? route.dataClass);

  const chain: LlmRouteTarget[] = [route.primary];
  if (route.secondary) {
    chain.push(route.secondary);
  }

  for (const target of chain) {
    assertProviderAllowed(target.provider, effectiveDataClass, options?.nodeEnv);
  }

  return chain;
}

/**
 * Enforce proposed per-plan report page budgets.
 * Free <= 10, Pro <= 40, Lab <= 100 (proposed config defaults).
 */
export function assertPageBudget(
  pages: number,
  plan: BillingPlanTier,
): { plan: BillingPlanTier; pages: number; limit: number; remaining: number } {
  if (!Number.isInteger(pages) || pages < 1) {
    throw new InvalidPageCountError(pages);
  }
  const limit = PROPOSED_PLAN_PAGE_BUDGETS[plan];
  if (pages > limit) {
    throw new PageBudgetExceededError(pages, limit, plan);
  }
  return { plan, pages, limit, remaining: limit - pages };
}

function isValidRate(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function isValidUsage(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

/**
 * Estimate job cost in microdollars (`1 USD = 1_000_000 µ$`).
 * Returns `null` when rates are unconfigured for any active component
 * (never invents prices and never treats unknown rates as zero).
 */
export function estimateJobCost(input: EstimateJobCostInput): JobCostEstimate {
  const rates = input.rates ?? null;
  const unconfiguredComponents: ("llm" | "ocr" | "gpu")[] = [];

  const hasAnyValidRate =
    rates !== null &&
    (isValidRate(rates.inputPerMTokUsd) ||
      isValidRate(rates.outputPerMTokUsd) ||
      isValidRate(rates.ocrPerPageUsd) ||
      isValidRate(rates.gpuUsdPerHour));

  if (!hasAnyValidRate) {
    if ((input.inputTokens ?? 0) > 0 || (input.outputTokens ?? 0) > 0) {
      unconfiguredComponents.push("llm");
    }
    if ((input.ocrPages ?? 0) > 0) {
      unconfiguredComponents.push("ocr");
    }
    if ((input.gpuSeconds ?? 0) > 0) {
      unconfiguredComponents.push("gpu");
    }
    return {
      llmCostUsdMicro: null,
      ocrCostUsdMicro: null,
      gpuCostUsdMicro: null,
      totalCostUsdMicro: null,
      unconfiguredComponents,
    };
  }

  const inTok = isValidUsage(input.inputTokens) ? input.inputTokens : 0;
  const outTok = isValidUsage(input.outputTokens) ? input.outputTokens : 0;
  const pages = isValidUsage(input.ocrPages) ? input.ocrPages : 0;
  const gpuSec = isValidUsage(input.gpuSeconds) ? input.gpuSeconds : 0;

  let llmCostUsdMicro: number | null = null;
  if (inTok > 0 || outTok > 0) {
    const inOk = inTok === 0 || isValidRate(rates.inputPerMTokUsd);
    const outOk = outTok === 0 || isValidRate(rates.outputPerMTokUsd);
    if (inOk && outOk) {
      const inRate = isValidRate(rates.inputPerMTokUsd) ? rates.inputPerMTokUsd : 0;
      const outRate = isValidRate(rates.outputPerMTokUsd) ? rates.outputPerMTokUsd : 0;
      llmCostUsdMicro = Math.round(inTok * inRate + outTok * outRate);
    } else {
      unconfiguredComponents.push("llm");
    }
  } else if (isValidRate(rates.inputPerMTokUsd) && isValidRate(rates.outputPerMTokUsd)) {
    llmCostUsdMicro = 0;
  }

  let ocrCostUsdMicro: number | null = null;
  if (pages > 0) {
    if (isValidRate(rates.ocrPerPageUsd)) {
      ocrCostUsdMicro = Math.round(pages * rates.ocrPerPageUsd * 1_000_000);
    } else {
      unconfiguredComponents.push("ocr");
    }
  } else if (isValidRate(rates.ocrPerPageUsd)) {
    ocrCostUsdMicro = 0;
  }

  let gpuCostUsdMicro: number | null = null;
  if (gpuSec > 0) {
    if (isValidRate(rates.gpuUsdPerHour)) {
      gpuCostUsdMicro = Math.round((gpuSec / 3600) * rates.gpuUsdPerHour * 1_000_000);
    } else {
      unconfiguredComponents.push("gpu");
    }
  } else if (isValidRate(rates.gpuUsdPerHour)) {
    gpuCostUsdMicro = 0;
  }

  if (unconfiguredComponents.length > 0) {
    return {
      llmCostUsdMicro,
      ocrCostUsdMicro,
      gpuCostUsdMicro,
      totalCostUsdMicro: null,
      unconfiguredComponents,
    };
  }

  const totalCostUsdMicro =
    (llmCostUsdMicro ?? 0) + (ocrCostUsdMicro ?? 0) + (gpuCostUsdMicro ?? 0);
  return {
    llmCostUsdMicro,
    ocrCostUsdMicro,
    gpuCostUsdMicro,
    totalCostUsdMicro,
    unconfiguredComponents,
  };
}
