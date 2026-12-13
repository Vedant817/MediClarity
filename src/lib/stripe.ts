import { serverEnv } from "./env.ts";
import Stripe from "stripe";
import type { BillingPlan } from "@/models/subscription";
import { planPrices, PRODUCT_CATALOG } from "@/config/product";
import { assertBillingTestMode } from "./billing/types.ts";

let stripeClient: Stripe | null = null;
const catalogValidations = new Map<string, Promise<void>>();

export function getStripe(): Stripe {
  const secretKey = serverEnv.STRIPE_SECRET_KEY;
  if (!secretKey) throw new Error("STRIPE_SECRET_KEY is not configured");
  assertBillingTestMode(secretKey, "Stripe");
  stripeClient ??= new Stripe(secretKey, { typescript: true });
  return stripeClient;
}

export { getAppUrl } from "./app-url.ts";

export function getPriceId(plan: Exclude<BillingPlan, "free">): string {
  const priceId = plan === "pro" ? serverEnv.STRIPE_PRO_PRICE_ID : serverEnv.STRIPE_LAB_PRICE_ID;
  if (!priceId) throw new Error(`Stripe price for ${plan} is not configured`);
  return priceId;
}

export function getCheckoutPriceIds(plan: Exclude<BillingPlan, "free">): string[] {
  if (plan === "pro") return [getPriceId("pro")];
  const usagePriceId = serverEnv.STRIPE_LAB_USAGE_PRICE_ID;
  if (!usagePriceId) throw new Error("STRIPE_LAB_USAGE_PRICE_ID is not configured");
  return [getPriceId("lab"), usagePriceId];
}

type CatalogPriceExpectation = {
  id: string;
  amount: number;
  usageType: "licensed" | "metered";
  label: string;
};

async function assertStripePrice(expectation: CatalogPriceExpectation): Promise<void> {
  const price = await getStripe().prices.retrieve(expectation.id);
  if (!price.active) throw new Error(`${expectation.label} Stripe price is inactive`);
  if (price.currency !== "usd") {
    throw new Error(`${expectation.label} Stripe price must use USD`);
  }
  if (price.unit_amount !== expectation.amount) {
    throw new Error(`${expectation.label} Stripe price amount does not match the product catalog`);
  }
  if (price.type !== "recurring" || price.recurring?.interval !== "month") {
    throw new Error(`${expectation.label} Stripe price must recur monthly`);
  }
  if (price.recurring.usage_type !== expectation.usageType) {
    throw new Error(`${expectation.label} Stripe price must use ${expectation.usageType} usage`);
  }
}

/** Fail checkout before creating a customer when Stripe and the public catalog drift. */
export function validateBillingCatalog(plan: Exclude<BillingPlan, "free">): Promise<void> {
  const cacheKey = `${plan}:${getCheckoutPriceIds(plan).join(":")}`;
  const existing = catalogValidations.get(cacheKey);
  if (existing) return existing;

  const validation =
    plan === "pro"
      ? assertStripePrice({
          id: getPriceId("pro"),
          amount: planPrices("pro", "USD"),
          usageType: "licensed",
          label: "Pro",
        })
      : Promise.all([
          assertStripePrice({
            id: getPriceId("lab"),
            amount: planPrices("lab", "USD"),
            usageType: "licensed",
            label: "Lab base",
          }),
          assertStripePrice({
            id: serverEnv.STRIPE_LAB_USAGE_PRICE_ID!,
            amount: PRODUCT_CATALOG.lab.prices.USD?.usage ?? 0,
            usageType: "metered",
            label: "Lab usage",
          }),
        ]).then(() => undefined);
  catalogValidations.set(cacheKey, validation);
  validation.catch(() => catalogValidations.delete(cacheKey));
  return validation;
}

export async function recordLabUsage(customerId: string, reportEventId: string): Promise<void> {
  const eventName = serverEnv.STRIPE_LAB_METER_EVENT_NAME;
  if (!eventName) throw new Error("STRIPE_LAB_METER_EVENT_NAME is not configured");
  await getStripe().billing.meterEvents.create({
    event_name: eventName,
    identifier: reportEventId,
    payload: { stripe_customer_id: customerId, value: "1" },
  });
}

export function planForPrices(priceIds: Array<string | null | undefined>): {
  plan: Exclude<BillingPlan, "free">;
  basePriceId: string;
} {
  const ids = new Set(priceIds.filter((value): value is string => Boolean(value)));
  const labPriceId = serverEnv.STRIPE_LAB_PRICE_ID;
  const proPriceId = serverEnv.STRIPE_PRO_PRICE_ID;
  if (labPriceId && ids.has(labPriceId)) return { plan: "lab", basePriceId: labPriceId };
  if (proPriceId && ids.has(proPriceId)) return { plan: "pro", basePriceId: proPriceId };
  throw new Error("Stripe subscription contains no configured base plan price");
}
