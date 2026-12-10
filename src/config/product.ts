/**
 * Versioned commercial policy used by both the UI and server enforcement.
 * Provider price IDs remain deployment configuration; these values describe
 * what those prices are expected to represent.
 *
 * Multi-currency (P6 T6.6): USD is the live Stripe price set. INR points are
 * *proposed experiment values as configuration*, not claims about what is
 * charged - a human sets the final INR prices and Razorpay plan IDs (HA).
 */

export const SUPPORTED_CURRENCIES = ["USD", "INR"] as const;
export type Currency = (typeof SUPPORTED_CURRENCIES)[number];

export type PlanPrices = { monthly: number; annual: number; usage?: number };

export type PlanCatalogEntry = {
  name: string;
  maxReportsPerMonth: number | null;
  prices: Partial<Record<Currency, PlanPrices>>;
};

export const PRODUCT_CATALOG = {
  free: {
    name: "Free",
    maxReportsPerMonth: 3,
    prices: {},
  },
  pro: {
    name: "Pro",
    maxReportsPerMonth: null,
    prices: {
      USD: { monthly: 1_900, annual: 19_000 },
      INR: { monthly: 149_900, annual: 1_499_000 },
    },
  },
  lab: {
    name: "Lab API",
    maxReportsPerMonth: null,
    prices: {
      USD: { monthly: 9_900, annual: 99_000, usage: 5 },
      INR: { monthly: 799_900, annual: 7_999_000, usage: 400 },
    },
  },
} satisfies Record<string, PlanCatalogEntry>;

export type PaidPlan = Exclude<keyof typeof PRODUCT_CATALOG, "free">;

export function planPrices(
  plan: PaidPlan,
  currency: Currency,
  interval: "month" | "year" = "month",
): number {
  const prices = PRODUCT_CATALOG[plan].prices[currency];
  const amount = interval === "year" ? prices?.annual : prices?.monthly;
  if (amount == null) throw new Error(`No ${currency} ${interval} price for ${plan}`);
  return amount;
}

export function isCurrency(value: unknown): value is Currency {
  return typeof value === "string" && (SUPPORTED_CURRENCIES as readonly string[]).includes(value);
}

// NumberFormat construction is expensive; the pricing surfaces format the
// same few (currency, fraction) pairs repeatedly.
const MONEY_FORMATS = new Map<string, Intl.NumberFormat>();

/** Minor units (cents/paise) to a localized currency string. */
export function formatMoney(minor: number, currency: Currency): string {
  const fractionDigits = minor % 100 === 0 ? 0 : 2;
  const key = `${currency}:${fractionDigits}`;
  let formatter = MONEY_FORMATS.get(key);
  if (!formatter) {
    formatter = new Intl.NumberFormat(currency === "INR" ? "en-IN" : "en-US", {
      style: "currency",
      currency,
      minimumFractionDigits: fractionDigits,
    });
    MONEY_FORMATS.set(key, formatter);
  }
  return formatter.format(minor / 100);
}

/** USD-only convenience for callers that predate multi-currency. */
export function formatUsd(cents: number): string {
  return formatMoney(cents, "USD");
}

export const API_LIMITS = {
  requestsPerMinute: 10,
  defaultMonthlyQuota: 2_000,
  maxActiveKeysPerAccount: 5,
  usageWindowRetentionDays: 2,
} as const;

/**
 * One-time report-credit packs (P6 T6.8). The prices are catalog points, like
 * the INR plan prices: configuration a human confirms, not a claim.
 */
export const CREDIT_PACKS = [
  { id: "reports-10", credits: 10, prices: { USD: 500, INR: 40_000 } },
] as const;

export type CreditPack = (typeof CREDIT_PACKS)[number];

export function creditPackById(id: string): CreditPack | null {
  return CREDIT_PACKS.find((pack) => pack.id === id) ?? null;
}
