"use client";

// Hero disclaimer with Hindi variant (Goal 7/7): same information-only
// copy as the server default, translated when the visitor chose हिंदी.
import { ShieldCheck } from "lucide-react";
import { HINDI_COPY } from "@/lib/i18n-hi";
import { useHindi } from "@/components/LanguageToggle";

export default function HeroDisclaimer() {
  const hindi = useHindi();
  return (
    <div className="mt-7 flex max-w-xl items-start gap-3 border-l-2 border-brand-teal pl-4 text-sm leading-6 text-brand-muted">
      <ShieldCheck className="mt-0.5 size-4 shrink-0 text-brand-teal" aria-hidden="true" />
      <p>
        {hindi
          ? HINDI_COPY.heroDisclaimer
          : "For information only, not medical advice or diagnosis. Always discuss results and urgent symptoms with a qualified clinician."}
      </p>
    </div>
  );
}
