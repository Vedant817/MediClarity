// Provider health probe (Goal 2/7 gap F).
//
// The retired-model incident: .env pointed at a model the provider had
// deleted, every summary 404'd, and the fallback was silent for days.
// This probe makes that class of failure loud and machine-checkable:
// /api/health reports degraded with a reason (model_not_found,
// provider_unreachable, model_not_present) that uptime monitors and
// operators can alert on. It never sends PHI - model-list endpoints only.

import { timingSafeEqual } from "node:crypto";
import { serverEnv } from "./env.ts";
import { LLM_TASKS, groqModelForTask } from "./llm.ts";

export type ProviderHealth = {
  status: "ok" | "degraded";
  provider: string;
  degraded: boolean;
  reasons: string[];
  checkedAt: string;
};

const TIMEOUT_MS = 3000;

async function fetchJson(fetchFn: typeof fetch, url: string, init?: RequestInit) {
  return fetchFn(url, {
    ...init,
    // Never follow redirects on a readiness probe: a redirecting upstream
    // must not bounce the probe (and any bearer header) elsewhere.
    redirect: "manual",
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
}

/**
 * Readiness authorization for /api/health (SysCrit MAJOR-2): the full
 * upstream probe runs only for a caller presenting the configured
 * shared secret. Constant-time comparison; no secret configured means
 * readiness is disabled (liveness only).
 */
export function isReadinessAuthorized(
  headers: { get(name: string): string | null },
  secret: string | undefined,
): boolean {
  if (!secret) return false;
  const presented = headers.get("x-health-secret") ?? "";
  const a = Buffer.from(presented);
  const b = Buffer.from(secret);
  return a.length === b.length && timingSafeEqual(a, b);
}

const CACHE_TTL_MS = 30_000;
const healthCache = new Map<string, { at: number; promise: Promise<ProviderHealth> }>();

export async function checkProviderHealth(fetchFn: typeof fetch = fetch): Promise<ProviderHealth> {
  // Cache only the real-fetch path (tests inject their own fetchFn and must
  // never see a stale result). Keyed by every input that changes the answer.
  const cacheable = fetchFn === fetch;
  const cacheKey = [
    serverEnv.AI_PROVIDER ?? "",
    serverEnv.LLM_GATEWAY_BASE_URL ?? "",
    serverEnv.VLLM_BASE_URL ?? "",
    serverEnv.LLM_GATEWAY_MODEL ?? "",
    serverEnv.ALLOW_HOSTED_PHI_LLM ?? "",
    serverEnv.PRE_RELEASE_ALLOW_HOSTED_LLM ?? "",
    serverEnv.GROQ_MODEL ?? "",
    serverEnv.GROQ_EXTRACT_MODEL ?? "",
    serverEnv.GROQ_ENRICH_MODEL ?? "",
    serverEnv.GROQ_SUMMARY_MODEL ?? "",
    serverEnv.GROQ_CHAT_MODEL ?? "",
  ].join("|");
  if (cacheable) {
    const hit = healthCache.get(cacheKey);
    if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.promise;
  }
  const promise = runProviderHealthCheck(fetchFn);
  if (cacheable) healthCache.set(cacheKey, { at: Date.now(), promise });
  return promise;
}

async function runProviderHealthCheck(fetchFn: typeof fetch): Promise<ProviderHealth> {
  const provider = (serverEnv.AI_PROVIDER || "gateway").trim().toLowerCase();
  const reasons: string[] = [];
  const checkedAt = new Date().toISOString();

  if (provider === "gateway") {
    const gatewayBase = (serverEnv.LLM_GATEWAY_BASE_URL || serverEnv.VLLM_BASE_URL || "").trim();
    if (!gatewayBase) {
      reasons.push("provider_unconfigured:LLM_GATEWAY_BASE_URL");
    } else {
      try {
        const headers: Record<string, string> = {};
        if (serverEnv.LLM_GATEWAY_API_KEY?.trim()) {
          headers.Authorization = `Bearer ${serverEnv.LLM_GATEWAY_API_KEY.trim()}`;
        }
        const normalizedBase = gatewayBase.replace(/\/+$/, "").replace(/\/v1$/i, "");
        const res = await fetchJson(fetchFn, `${normalizedBase}/v1/models`, {
          headers,
        });
        if (!res.ok) reasons.push(`provider_unreachable:${res.status}`);
      } catch {
        reasons.push("provider_unreachable");
      }
    }
  } else if (provider === "groq") {
    const preReleaseAllowed =
      serverEnv.ALLOW_HOSTED_PHI_LLM && serverEnv.PRE_RELEASE_ALLOW_HOSTED_LLM;
    if (serverEnv.NODE_ENV === "production" && !preReleaseAllowed) {
      reasons.push("provider_refused_in_production:groq");
    } else {
      const apiKey = serverEnv.GROQ_API_KEY?.trim();
      if (!apiKey) {
        reasons.push("provider_unconfigured:GROQ_API_KEY");
      } else {
        let wanted: string[] = [];
        try {
          wanted = [...new Set(LLM_TASKS.map((t) => groqModelForTask(t)))];
        } catch {
          reasons.push("provider_unconfigured:GROQ_MODEL");
        }
        if (wanted.length > 0) {
          try {
            const res = await fetchJson(fetchFn, "https://api.groq.com/openai/v1/models", {
              headers: { Authorization: `Bearer ${apiKey}` },
            });
            if (!res.ok) {
              reasons.push(`provider_unreachable:${res.status}`);
            } else {
              const body = (await res.json()) as { data?: { id?: string }[] };
              const ids = new Set((body.data ?? []).map((m) => m.id ?? ""));
              for (const id of wanted) {
                if (!ids.has(id)) reasons.push(`model_not_found:${id}`);
              }
            }
          } catch {
            reasons.push("provider_unreachable");
          }
        }
      }
    }
  } else {
    reasons.push(`unsupported_provider:${provider}`);
  }

  return {
    status: reasons.length > 0 ? "degraded" : "ok",
    provider,
    degraded: reasons.length > 0,
    reasons,
    checkedAt,
  };
}
