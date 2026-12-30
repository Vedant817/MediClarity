import type { Currency } from "@/config/product";
import { razorpayProvider } from "./razorpay";
import { stripeProvider } from "./stripe-provider";
import { ProviderUnsupported, type PaymentProvider } from "./types";

export * from "./types";
export { razorpayProvider, stripeProvider };

/** The provider that serves a currency. No silent cross-provider fallback. */
export function providerFor(currency: Currency): PaymentProvider {
  if (currency === "INR") return razorpayProvider;
  if (currency === "USD") return stripeProvider;
  throw new ProviderUnsupported(`No payment provider for ${currency}`);
}
