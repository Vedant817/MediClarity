"use client";

import { useEffect, useState } from "react";
import { FileText } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";

type Profile = {
  legalName?: string | null;
  gstin?: string | null;
  address?: {
    line1?: string;
    line2?: string;
    city?: string;
    state?: string;
    postalCode?: string;
    country?: string;
  } | null;
};

/**
 * P6 T6.6: the invoice details a business needs on a GST invoice. Optional:
 * a personal account bills without them. The GSTIN format is checked on the
 * server too; a human accountant reviews the final invoice fields (HA).
 */
export default function BillingDetailsCard() {
  const [profile, setProfile] = useState<Profile>({});
  const [status, setStatus] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    fetch("/api/billing/profile")
      .then((response) => (response.ok ? response.json() : null))
      .then((data) => {
        if (data?.profile) setProfile(data.profile);
      })
      .catch(() => null);
  }, []);

  const address = profile.address ?? {};
  const setAddress = (patch: Partial<NonNullable<Profile["address"]>>) =>
    setProfile((current) => ({ ...current, address: { ...(current.address ?? {}), ...patch } }));

  async function save() {
    setSaving(true);
    setStatus("Saving…");
    try {
      const response = await fetch("/api/billing/profile", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          legalName: profile.legalName || undefined,
          gstin: profile.gstin || null,
          address,
        }),
      });
      if (response.ok) {
        setStatus("Billing details saved");
        return;
      }
      const data = await response.json().catch(() => null);
      setStatus(data?.error ?? "Billing details could not be saved");
    } catch {
      setStatus("Could not reach the server. Check your connection and try again.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <FileText className="h-5 w-5 text-brand-teal" />
          Invoice details
        </CardTitle>
      </CardHeader>
      <CardContent className="grid gap-4 md:grid-cols-2">
        <label className="text-sm font-medium">
          Legal / business name
          <Input
            value={profile.legalName ?? ""}
            onChange={(event) => setProfile({ ...profile, legalName: event.target.value })}
            placeholder="Optional"
          />
        </label>
        <label className="text-sm font-medium">
          GSTIN (for a business invoice)
          <Input
            value={profile.gstin ?? ""}
            onChange={(event) => setProfile({ ...profile, gstin: event.target.value })}
            placeholder="22AAAAA0000A1Z5"
            maxLength={15}
          />
        </label>
        <label className="text-sm font-medium md:col-span-2">
          Address line 1
          <Input
            value={address.line1 ?? ""}
            onChange={(event) => setAddress({ line1: event.target.value })}
          />
        </label>
        <label className="text-sm font-medium md:col-span-2">
          Address line 2
          <Input
            value={address.line2 ?? ""}
            onChange={(event) => setAddress({ line2: event.target.value })}
            placeholder="Optional"
          />
        </label>
        <label className="text-sm font-medium">
          City
          <Input
            value={address.city ?? ""}
            onChange={(event) => setAddress({ city: event.target.value })}
          />
        </label>
        <label className="text-sm font-medium">
          State
          <Input
            value={address.state ?? ""}
            onChange={(event) => setAddress({ state: event.target.value })}
          />
        </label>
        <label className="text-sm font-medium">
          Postal code
          <Input
            value={address.postalCode ?? ""}
            onChange={(event) => setAddress({ postalCode: event.target.value })}
          />
        </label>
        <label className="text-sm font-medium">
          Country (2-letter)
          <Input
            value={address.country ?? "IN"}
            maxLength={2}
            onChange={(event) => setAddress({ country: event.target.value.toUpperCase() })}
          />
        </label>
        <div className="flex items-center gap-3 md:col-span-2">
          <Button
            onClick={() => void save()}
            disabled={saving}
            className="bg-brand-teal hover:bg-brand-teal-deep"
          >
            {saving ? "Saving…" : "Save invoice details"}
          </Button>
          <span className="text-sm text-brand-muted" aria-live="polite">
            {status}
          </span>
        </div>
      </CardContent>
    </Card>
  );
}
