"use client";

import { FormEvent, useEffect, useState } from "react";
import { Building2 } from "lucide-react";
import Image from "next/image";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

type Brand = { organizationName: string; logoUrl: string; accentColor: string };
const defaults: Brand = { organizationName: "", logoUrl: "", accentColor: "#0f766e" };

export default function LabBrandPage() {
  const [brand, setBrand] = useState<Brand>(defaults);
  const [savedLogoUrl, setSavedLogoUrl] = useState("");
  const [logoVersion, setLogoVersion] = useState(0);
  const [logoError, setLogoError] = useState(false);
  const [status, setStatus] = useState("Loading…");
  const [saving, setSaving] = useState(false);
  const [canEdit, setCanEdit] = useState(false);

  useEffect(() => {
    fetch("/api/lab-brand")
      .then(async (response) => {
        const data = await response.json().catch(() => ({}));
        if (!response.ok) {
          setStatus(data.error || "Brand settings could not be loaded");
          return;
        }
        if (data.brand) {
          const next = { ...defaults, ...data.brand };
          setBrand(next);
          setSavedLogoUrl(next.logoUrl || "");
        }
        setCanEdit(true);
        setStatus("");
      })
      .catch(() => setStatus("Brand settings could not be loaded"));
  }, []);

  async function save(event: FormEvent) {
    event.preventDefault();
    if (saving) return;
    setSaving(true);
    setStatus("Saving…");
    try {
      const response = await fetch("/api/lab-brand", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(brand),
      });
      const data = await response.json().catch(() => ({}));
      if (response.ok) {
        setSavedLogoUrl(brand.logoUrl.trim());
        setLogoVersion((v) => v + 1);
        setLogoError(false);
        setStatus("Brand settings saved");
      } else {
        setStatus(data.error || "Brand settings could not be saved");
      }
    } catch {
      setStatus("Brand settings could not be saved. Check your connection.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <main className="mx-auto max-w-5xl space-y-6 p-4 md:p-8">
      <header className="border-l-4 border-brand-teal pl-5">
        <p className="font-mono text-xs uppercase tracking-[0.2em] text-brand-teal">Lab plan</p>
        <h1 className="mt-2 text-3xl font-semibold">Shared-report branding</h1>
        <p className="mt-2 text-brand-muted">
          Add your organization identity to public report links. Custom domains are not included.
        </p>
      </header>

      <div className="grid gap-6 lg:grid-cols-[1fr_0.8fr]">
        <form onSubmit={save} className="space-y-5 border border-brand-line bg-card p-6 shadow-sm">
          <label className="block text-sm font-medium">
            Organization name
            <Input
              className="mt-2"
              value={brand.organizationName}
              onChange={(event) => setBrand({ ...brand, organizationName: event.target.value })}
              minLength={2}
              maxLength={80}
              required
              disabled={!canEdit}
            />
          </label>
          <label className="block text-sm font-medium">
            Logo URL <span className="font-normal text-brand-muted">(optional, HTTPS)</span>
            <Input
              className="mt-2"
              type="url"
              inputMode="url"
              placeholder="https://lab.example/logo.png"
              value={brand.logoUrl}
              onChange={(event) => setBrand({ ...brand, logoUrl: event.target.value })}
              disabled={!canEdit}
            />
          </label>
          <label className="block text-sm font-medium">
            Accent color
            <span className="mt-2 flex items-center gap-3">
              <input
                className="h-10 w-14 rounded border p-1"
                type="color"
                value={brand.accentColor}
                onChange={(event) => setBrand({ ...brand, accentColor: event.target.value })}
                disabled={!canEdit}
                aria-label="Accent color picker"
              />
              <Input
                aria-label="Accent color hex value"
                value={brand.accentColor}
                pattern="#[0-9a-fA-F]{6}"
                onChange={(event) => setBrand({ ...brand, accentColor: event.target.value })}
                disabled={!canEdit}
              />
            </span>
          </label>
          <div className="flex items-center gap-3">
            <Button
              type="submit"
              className="bg-brand-teal hover:bg-brand-teal-deep"
              disabled={!canEdit || saving}
            >
              {saving ? "Saving…" : "Save branding"}
            </Button>
            <span className="text-sm text-brand-muted" aria-live="polite">
              {status}
            </span>
          </div>
        </form>

        <section className="border border-brand-line bg-brand-paper p-6" aria-label="Brand preview">
          <p className="font-mono text-xs uppercase tracking-wider text-brand-muted">
            Public share preview
          </p>
          <div
            className="mt-4 border-l-4 bg-card p-5 shadow-sm"
            style={{ borderLeftColor: brand.accentColor }}
          >
            {savedLogoUrl && !logoError ? (
              <Image
                className="mb-4 h-auto max-h-12 w-auto max-w-48 object-contain"
                src={`/api/lab-brand/logo?v=${logoVersion}`}
                width={192}
                height={48}
                unoptimized
                onError={() => setLogoError(true)}
                alt={`${brand.organizationName || "Organization"} logo`}
              />
            ) : (
              <Building2 className="mb-4 h-9 w-9" style={{ color: brand.accentColor }} />
            )}
            {brand.logoUrl.trim() !== savedLogoUrl && (
              <p className="mb-2 text-xs text-brand-muted">
                Save branding to preview the updated logo (PNG, JPEG, or WebP over HTTPS).
              </p>
            )}
            {logoError && savedLogoUrl && (
              <p className="mb-2 text-xs text-rose-700">
                Could not load that logo. Use a direct PNG, JPEG, or WebP HTTPS URL under 1 MB.
              </p>
            )}
            <p className="text-sm font-semibold" style={{ color: brand.accentColor }}>
              {brand.organizationName || "Your laboratory"}
            </p>
            <h2 className="mt-1 text-xl font-semibold">Lab report overview</h2>
            <p className="mt-3 text-xs text-brand-muted">
              Structured and shared securely through MediClarity.
            </p>
          </div>
        </section>
      </div>
    </main>
  );
}
