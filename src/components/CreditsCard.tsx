"use client";

import { useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { Coins } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { formatMoney, type Currency } from "@/config/product";

type Pack = { id: string; credits: number; prices: Partial<Record<Currency, number>> };

type RazorpayResponse = {
  razorpay_order_id: string;
  razorpay_payment_id: string;
  razorpay_signature: string;
};

type RazorpayCheckout = { open: () => void };

declare global {
  interface Window {
    Razorpay?: new (options: Record<string, unknown>) => RazorpayCheckout;
  }
}

function loadRazorpay(): Promise<boolean> {
  if (window.Razorpay) return Promise.resolve(true);
  return new Promise((resolve) => {
    const script = document.createElement("script");
    script.src = "https://checkout.razorpay.com/v1/checkout.js";
    script.onload = () => resolve(Boolean(window.Razorpay));
    script.onerror = () => resolve(false);
    document.body.appendChild(script);
  });
}

/** P6 T6.8: the balance and the one-time credit packs (Stripe USD, Razorpay INR). */
export default function CreditsCard() {
  const searchParams = useSearchParams();
  const [balance, setBalance] = useState<number | null>(null);
  const [packs, setPacks] = useState<Pack[]>([]);
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);

  const load = () =>
    fetch("/api/billing/credits")
      .then((response) => (response.ok ? response.json() : null))
      .then((data) => {
        if (!data) return;
        setBalance(data.balance);
        setPacks(data.packs ?? []);
      })
      .catch(() => null);

  useEffect(() => {
    void load();
    const creditParam = searchParams.get("credits");
    if (creditParam === "success") {
      setStatus("Payment received — your credit balance updates as soon as checkout confirms.");
    } else if (creditParam === "cancelled") {
      setStatus("Credit checkout was cancelled. No charge was made.");
    }
  }, [searchParams]);

  async function verify(payload: RazorpayResponse) {
    try {
      const response = await fetch("/api/billing/credits/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = (await response.json().catch(() => null)) as { error?: string } | null;
      setStatus(response.ok ? "Credits added" : data?.error || "The payment could not be verified");
      if (response.ok) void load();
    } catch {
      setStatus("Network error while verifying payment. Contact support if charged.");
    }
  }

  async function buy(pack: Pack, currency: Currency) {
    setBusy(true);
    setStatus("");
    try {
      const response = await fetch("/api/billing/credits", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ packId: pack.id, currency }),
      });
      const data = await response.json().catch(() => null);
      if (!response.ok || !data) {
        setStatus(data?.error ?? "Credits are temporarily unavailable");
        return;
      }
      if (data.url) {
        window.location.assign(data.url);
        return;
      }
      // Razorpay: open Checkout for the server-created order, then verify.
      if (!(await loadRazorpay()) || !window.Razorpay) {
        setStatus("Razorpay checkout could not be loaded.");
        return;
      }
      const checkout = new window.Razorpay({
        key: data.keyId,
        order_id: data.orderId,
        amount: data.amount,
        currency: data.currency,
        name: "MediClarity",
        description: `${data.credits} report credits`,
        handler: (payload: RazorpayResponse) => void verify(payload),
        theme: { color: "#384fd3" },
      });
      checkout.open();
    } catch {
      setStatus("Could not reach checkout. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Coins className="h-5 w-5 text-brand-teal" />
          Report credits
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3 text-sm text-brand-muted">
        <p>
          Balance: <strong className="text-brand-pine">{balance === null ? "…" : balance}</strong>{" "}
          credit
          {balance === 1 ? "" : "s"}. Credits cover a report beyond your monthly plan limit and
          never expire in this release.
        </p>
        <div className="flex flex-wrap gap-3">
          {packs.map((pack) => (
            <div key={pack.id} className="rounded-lg border p-3">
              <p className="font-medium text-brand-pine">{pack.credits} report credits</p>
              <div className="mt-2 flex flex-wrap gap-2">
                {pack.prices.USD != null && (
                  <Button
                    size="sm"
                    disabled={busy}
                    onClick={() => void buy(pack, "USD")}
                    className="bg-brand-teal hover:bg-brand-teal-deep"
                  >
                    Buy for {formatMoney(pack.prices.USD, "USD")}
                  </Button>
                )}
                {pack.prices.INR != null && (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy}
                    onClick={() => void buy(pack, "INR")}
                  >
                    Pay {formatMoney(pack.prices.INR, "INR")} with UPI
                  </Button>
                )}
              </div>
            </div>
          ))}
        </div>
        {packs.some((pack) => pack.prices.INR != null) && (
          <p className="text-xs text-brand-muted">
            INR packs use Razorpay UPI credits (when INR billing is enabled).
          </p>
        )}
        <p className="text-xs text-brand-muted" aria-live="polite">
          {status}
        </p>
      </CardContent>
    </Card>
  );
}
