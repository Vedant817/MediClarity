import { formatMoney, planPrices, PRODUCT_CATALOG, type Currency } from "@/config/product";
import type { BillingPlan } from "@/models/subscription";

export type PlanAction = Exclude<BillingPlan, "free"> | "free";
export type BillingInterval = "month" | "year";

export type PlanDisplay = {
  name: string;
  price: string;
  suffix: string;
  description: string;
  features: string[];
  action: PlanAction;
};

/**
 * Single source of truth for plan cards shown on the marketing landing
 * page and the authenticated /pricing page. Prices come from the product
 * catalog so the provider and the UI cannot drift apart.
 */
export function getPlanDisplay(currency: Currency = "USD"): PlanDisplay[] {
  const suffix = "per month";
  return [
    {
      name: PRODUCT_CATALOG.free.name,
      price: formatMoney(0, currency),
      suffix: "forever",
      description: "Understand an occasional report.",
      features: [
        `${PRODUCT_CATALOG.free.maxReportsPerMonth} reports each month`,
        "Patient-friendly summary",
        "Report Q&A",
      ],
      action: "free",
    },
    {
      name: PRODUCT_CATALOG.pro.name,
      price: formatMoney(planPrices("pro", currency), currency),
      suffix,
      description: "Build a longitudinal health record.",
      features: [
        "Unlimited reports",
        "Trends and normalized results",
        "Share, medications, and education",
      ],
      action: "pro",
    },
    {
      name: PRODUCT_CATALOG.lab.name,
      price: formatMoney(planPrices("lab", currency), currency),
      suffix,
      description: "Structure reports for your product or lab.",
      features: [
        "API keys and usage dashboard",
        "Lab rows and FHIR output",
        `${formatMoney(PRODUCT_CATALOG.lab.prices[currency]?.usage ?? 0, currency)} per processed report`,
      ],
      action: "lab",
    },
  ];
}
