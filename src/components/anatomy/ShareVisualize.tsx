"use client";

import { useState } from "react";
import dynamic from "next/dynamic";
import { Skeleton } from "@/components/ui/skeleton";
import { getOrganModel } from "@/lib/anatomy/registry";
import { ORGAN_DISPLAY_NAMES } from "@/lib/anatomy/organ-taxonomy";
import type { VisualizationSuggestion } from "@/lib/anatomy/types";

const OrganCompare = dynamic(() => import("@/components/anatomy/OrganCompare"), {
  ssr: false,
  loading: () => (
    <div className="rounded-2xl border border-brand-line bg-card p-6">
      <Skeleton className="h-5 w-48" />
      <Skeleton className="mt-4 h-72 w-full" />
    </div>
  ),
});

/**
 * Public 3D section for shared report links. Rendered only when the share
 * carries visualizations; otherwise the page stays exactly as before.
 */
export default function ShareVisualize({
  visualizations,
  caption,
}: {
  visualizations: VisualizationSuggestion[];
  caption: string;
}) {
  const [active, setActive] = useState(0);
  const suggestion = visualizations[active] ?? visualizations[0];
  if (!suggestion) return null;
  return (
    <section className="overflow-hidden border border-brand-line bg-card shadow-sm">
      <div className="border-b border-brand-line px-5 py-3 font-mono text-xs uppercase tracking-wider text-brand-muted">
        3D explanation
      </div>
      <div className="space-y-8 p-5">
        {visualizations.length > 1 && (
          <div className="flex flex-wrap gap-2" role="group" aria-label="Shared report topics">
            {visualizations.map((item, index) => (
              <button
                key={item.organId}
                type="button"
                onClick={() => setActive(index)}
                aria-pressed={item === suggestion}
                className="rounded-lg border border-brand-line px-3 py-2 text-sm font-medium aria-pressed:bg-brand-mint"
              >
                {ORGAN_DISPLAY_NAMES[item.organId]}
              </button>
            ))}
          </div>
        )}
        <OrganCompare
          key={suggestion.organId}
          entry={getOrganModel(suggestion.organId)}
          suggestion={suggestion}
          caption={caption}
        />
      </div>
    </section>
  );
}
