"use client";

// P6 T6.2 — the paywall moment shown when a free record has enough history to
// be worth comparing. The preview uses real axes and a blurred line with no
// values: it shows the shape of the value without disclosing any data.

import Link from "next/link";
import { Lock, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import type { GatedFeature } from "@/lib/paywall";

const COPY: Record<GatedFeature, { title: string; body: string }> = {
  trends: {
    title: "See your values move over time",
    body: "Pro keeps every retest on one timeline, with the range your lab printed alongside each point.",
  },
  share: {
    title: "Share a clean summary with your doctor",
    body: "Pro creates expiring share links and printable doctor packets from your record.",
  },
  packet: {
    title: "Take a printable packet to your appointment",
    body: "Pro turns your record into a one-page doctor packet you can hand over.",
  },
  medications: {
    title: "Keep your medicines next to your results",
    body: "Pro links medicines to the reports that mention them.",
  },
  education: {
    title: "Learn from your own results",
    body: "Pro generates short explainers from the rows that are out of range.",
  },
  triage: {
    title: "Urgency guidance",
    body: "Pro includes symptom guidance that points to a clinician.",
  },
  api: {
    title: "Lab API",
    body: "The Lab API is a separate plan for labs and clinics.",
  },
  voice: {
    title: "Voice",
    body: "Voice Call and Live Camera + Voice explain your saved record and printed labels aloud for information only — available within your monthly voice and AI allowance.",
  },
  chat: {
    title: "Record chat",
    body: "Record chat is available on all plans within the shared monthly AI allowance.",
  },
};

const FALLBACK = {
  title: "This feature is part of Pro",
  body: "Upgrade to keep your record working for you.",
};

export default function PaywallCard({
  feature,
  className,
  onDismiss,
}: {
  feature: GatedFeature;
  className?: string;
  onDismiss?: () => void;
}) {
  const copy = COPY[feature] ?? FALLBACK;
  return (
    <section
      className={`relative rounded-2xl border border-amber-200 bg-amber-50 p-6 ${className ?? ""}`.trim()}
      aria-label="Upgrade to continue"
    >
      {onDismiss ? (
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Dismiss"
          className="absolute right-3 top-3 rounded p-1 text-brand-muted hover:bg-muted"
        >
          <X className="h-4 w-4" />
        </button>
      ) : null}
      <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-amber-800">
        <Lock className="h-3.5 w-3.5" aria-hidden="true" /> Pro
      </div>
      <h2 className="mt-2 text-xl font-semibold text-brand-pine">{copy.title}</h2>
      <p className="mt-1 max-w-xl text-sm text-brand-muted">{copy.body}</p>

      {/* Real axes, blurred line, no values. */}
      <div className="mt-4 max-w-sm" aria-hidden="true">
        <svg viewBox="0 0 320 96" className="h-24 w-full text-brand-line" role="presentation">
          <line x1="28" y1="8" x2="28" y2="80" stroke="currentColor" strokeWidth="1" />
          <line x1="28" y1="80" x2="312" y2="80" stroke="currentColor" strokeWidth="1" />
          <line
            x1="28"
            y1="44"
            x2="312"
            y2="44"
            stroke="currentColor"
            strokeWidth="1"
            strokeDasharray="3 4"
          />
          <polyline
            points="40,64 88,58 136,66 184,40 232,46 280,28"
            fill="none"
            stroke="currentColor"
            strokeWidth="3"
            className="text-brand-teal blur-[3px]"
          />
        </svg>
      </div>

      <Button asChild className="mt-5 bg-primary text-primary-foreground hover:bg-primary/90">
        <Link href="/pricing">See plans</Link>
      </Button>
    </section>
  );
}
