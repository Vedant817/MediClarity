// T7.5 — Per-org quotas, metering, and overage billing (pure policy helpers).
//
// Grounds every plan limit and overage unit price directly in
// `src/config/product.ts` (`PRODUCT_CATALOG`, `API_LIMITS`) and shares the
// exact cost-unit formula from `src/server/scale/admission.ts` (T9.8).
// `orgId` and `plan` are always derived server-side (N6) — never trusted
// from client input.

import { API_LIMITS, PRODUCT_CATALOG, type Currency } from "../config/product.ts";
import type { OrgPlan } from "../models/organization.ts";
import {
  computeRequestCostUnits,
  ORG_CAP_RETRY_AFTER_SECONDS,
  type LlmTier,
  type RequestModality,
} from "../server/scale/admission.ts";

export interface OrgPlanQuota {
  readonly plan: OrgPlan;
  /** Monthly patient report quota (`null` = unlimited). */
  readonly maxReportsPerMonth: number | null;
  /** Included monthly Lab API cost units (`0` = API not enabled). */
  readonly includedApiUnitsPerMonth: number;
  /** Maximum active organization members. */
  readonly maxMembers: number;
  /** Maximum profiles (family members / patients) inside one org. */
  readonly maxProfiles: number;
  /** Maximum concurrent in-flight processing jobs. */
  readonly maxInFlightJobs: number;
  /** Maximum active API keys per organization. */
  readonly maxActiveApiKeys: number;
  /** Per-minute API rate limit (0 when API not enabled). */
  readonly apiRequestsPerMinute: number;
  /** Whether metered API overage is billed past included units. */
  readonly overageEnabled: boolean;
}

/**
 * Canonical per-org quotas aligned with `PRODUCT_CATALOG`, `API_LIMITS`, and
 * ADR-0037 (`pro_family` <= 5 profiles).
 */
export const ORG_PLAN_QUOTAS: Readonly<Record<OrgPlan, OrgPlanQuota>> = Object.freeze({
  free: Object.freeze({
    plan: "free",
    maxReportsPerMonth: PRODUCT_CATALOG.free.maxReportsPerMonth,
    includedApiUnitsPerMonth: 0,
    maxMembers: 1,
    maxProfiles: 1,
    maxInFlightJobs: 1,
    maxActiveApiKeys: 0,
    apiRequestsPerMinute: 0,
    overageEnabled: false,
  }),
  pro: Object.freeze({
    plan: "pro",
    maxReportsPerMonth: PRODUCT_CATALOG.pro.maxReportsPerMonth,
    includedApiUnitsPerMonth: 0,
    maxMembers: 1,
    maxProfiles: 1,
    maxInFlightJobs: 2,
    maxActiveApiKeys: 0,
    apiRequestsPerMinute: 0,
    overageEnabled: false,
  }),
  pro_family: Object.freeze({
    plan: "pro_family",
    maxReportsPerMonth: PRODUCT_CATALOG.pro.maxReportsPerMonth,
    includedApiUnitsPerMonth: 0,
    maxMembers: 5,
    maxProfiles: 5,
    maxInFlightJobs: 3,
    maxActiveApiKeys: 0,
    apiRequestsPerMinute: 0,
    overageEnabled: false,
  }),
  lab: Object.freeze({
    plan: "lab",
    maxReportsPerMonth: PRODUCT_CATALOG.lab.maxReportsPerMonth,
    includedApiUnitsPerMonth: API_LIMITS.defaultMonthlyQuota,
    maxMembers: 25,
    maxProfiles: 100,
    maxInFlightJobs: 10,
    maxActiveApiKeys: API_LIMITS.maxActiveKeysPerAccount,
    apiRequestsPerMinute: API_LIMITS.requestsPerMinute,
    overageEnabled: true,
  }),
});

export function getOrgPlanQuota(plan: OrgPlan): OrgPlanQuota {
  return ORG_PLAN_QUOTAS[plan] ?? ORG_PLAN_QUOTAS.free;
}

export function meterOrgApiCostUnits(input: {
  pages: number;
  modality: RequestModality;
  llmTier: LlmTier;
}): number {
  return computeRequestCostUnits(input);
}

export interface OrgOverageResult {
  readonly currency: Currency;
  readonly includedUnits: number;
  readonly usedUnits: number;
  readonly overageUnits: number;
  readonly unitPriceMinor: number;
  /** Exact integer minor units (USD cents or INR paise). */
  readonly amountMinor: number;
}

export function computeOrgMonthlyOverage(input: {
  plan: OrgPlan;
  usedUnits: number;
  currency?: Currency;
}): OrgOverageResult {
  const quota = getOrgPlanQuota(input.plan);
  const currency: Currency = input.currency ?? "USD";
  const safeUsed =
    typeof input.usedUnits === "number" && Number.isFinite(input.usedUnits) && input.usedUnits > 0
      ? Math.ceil(input.usedUnits)
      : 0;
  const overageUnits = Math.max(0, safeUsed - quota.includedApiUnitsPerMonth);
  const unitPriceMinor =
    quota.overageEnabled && PRODUCT_CATALOG.lab.prices[currency]?.usage !== undefined
      ? (PRODUCT_CATALOG.lab.prices[currency]?.usage ?? 0)
      : 0;
  return {
    currency,
    includedUnits: quota.includedApiUnitsPerMonth,
    usedUnits: safeUsed,
    overageUnits,
    unitPriceMinor,
    amountMinor: quota.overageEnabled ? overageUnits * unitPriceMinor : 0,
  };
}

export type OrgQuotaAction =
  | { kind: "report_upload"; usedThisMonth: number; requested?: number }
  | {
      kind: "api_request";
      usedUnitsThisMonth: number;
      requestedUnits: number;
      inFlightJobs: number;
      allowOverage?: boolean;
      currency?: Currency;
    }
  | { kind: "add_member"; currentMembers: number }
  | { kind: "add_profile"; currentProfiles: number }
  | { kind: "create_api_key"; activeKeys: number };

export type OrgQuotaDecision =
  | {
      allowed: true;
      remaining: number | null;
      overageUnits?: number;
      overageAmountMinor?: number;
    }
  | {
      allowed: false;
      httpStatus: 402 | 409 | 429;
      code:
        | "REPORT_QUOTA_EXCEEDED"
        | "API_PLAN_REQUIRED"
        | "API_QUOTA_EXCEEDED"
        | "ORG_IN_FLIGHT_CAP_EXCEEDED"
        | "ORG_MEMBER_LIMIT_REACHED"
        | "ORG_PROFILE_LIMIT_REACHED"
        | "API_KEY_LIMIT_REACHED";
      retryAfterSeconds?: number;
    };

export function evaluateOrgQuota(plan: OrgPlan, action: OrgQuotaAction): OrgQuotaDecision {
  const quota = getOrgPlanQuota(plan);

  switch (action.kind) {
    case "report_upload": {
      const requested = Math.max(1, Math.floor(action.requested ?? 1));
      if (quota.maxReportsPerMonth === null) return { allowed: true, remaining: null };
      const used = Math.max(0, Math.floor(action.usedThisMonth));
      if (used + requested > quota.maxReportsPerMonth) {
        return { allowed: false, httpStatus: 402, code: "REPORT_QUOTA_EXCEEDED" };
      }
      return { allowed: true, remaining: quota.maxReportsPerMonth - (used + requested) };
    }
    case "api_request": {
      if (quota.includedApiUnitsPerMonth <= 0) {
        return { allowed: false, httpStatus: 402, code: "API_PLAN_REQUIRED" };
      }
      const inFlight = Math.max(0, Math.floor(action.inFlightJobs));
      if (inFlight >= quota.maxInFlightJobs) {
        return {
          allowed: false,
          httpStatus: 429,
          code: "ORG_IN_FLIGHT_CAP_EXCEEDED",
          retryAfterSeconds: ORG_CAP_RETRY_AFTER_SECONDS,
        };
      }
      const requested = Math.max(1, Math.ceil(action.requestedUnits));
      const used = Math.max(0, Math.ceil(action.usedUnitsThisMonth));
      const nextTotal = used + requested;
      if (nextTotal > quota.includedApiUnitsPerMonth) {
        if (!action.allowOverage || !quota.overageEnabled) {
          return { allowed: false, httpStatus: 429, code: "API_QUOTA_EXCEEDED" };
        }
        const overage = computeOrgMonthlyOverage({
          plan,
          usedUnits: nextTotal,
          currency: action.currency,
        });
        return {
          allowed: true,
          remaining: 0,
          overageUnits: overage.overageUnits,
          overageAmountMinor: overage.amountMinor,
        };
      }
      return { allowed: true, remaining: quota.includedApiUnitsPerMonth - nextTotal };
    }
    case "add_member": {
      const current = Math.max(0, Math.floor(action.currentMembers));
      if (current >= quota.maxMembers) {
        return { allowed: false, httpStatus: 409, code: "ORG_MEMBER_LIMIT_REACHED" };
      }
      return { allowed: true, remaining: quota.maxMembers - (current + 1) };
    }
    case "add_profile": {
      const current = Math.max(0, Math.floor(action.currentProfiles));
      if (current >= quota.maxProfiles) {
        return { allowed: false, httpStatus: 402, code: "ORG_PROFILE_LIMIT_REACHED" };
      }
      return { allowed: true, remaining: quota.maxProfiles - (current + 1) };
    }
    case "create_api_key": {
      if (quota.maxActiveApiKeys <= 0) {
        return { allowed: false, httpStatus: 402, code: "API_PLAN_REQUIRED" };
      }
      const active = Math.max(0, Math.floor(action.activeKeys));
      if (active >= quota.maxActiveApiKeys) {
        return { allowed: false, httpStatus: 409, code: "API_KEY_LIMIT_REACHED" };
      }
      return { allowed: true, remaining: quota.maxActiveApiKeys - (active + 1) };
    }
  }
}
