"use client";

import { useEffect, useState } from "react";
import dynamic from "next/dynamic";
import Markdown from "@/components/Markdown";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { toCaptionExcerpt } from "@/lib/summary-excerpt";
import { printedRange } from "@/lib/anatomy/highlight-info";
import LabValue from "@/components/LabValue";
import { getOrganModel } from "@/lib/anatomy/registry";
import {
  ORGAN_DISPLAY_NAMES,
  ORGAN_IDS,
  VISUALIZATION_COPY,
  type OrganId,
  type VisualizationSuggestion,
} from "@/lib/anatomy/types";

const OrganCompare = dynamic(() => import("@/components/anatomy/OrganCompare"), {
  ssr: false,
  loading: () => (
    <div className="rounded-2xl border border-brand-line bg-card p-6">
      <Skeleton className="h-5 w-48" />
      <Skeleton className="mt-4 h-72 w-full" />
    </div>
  ),
});

type VisualizeResponse = {
  visualizations: VisualizationSuggestion[];
  allowReview?: boolean;
  cached?: boolean;
  disclaimer?: string;
  error?: string;
  upgradeUrl?: string;
};

type LoadState =
  | { status: "loading" }
  | { status: "error"; message: string; upgradeUrl?: string }
  | { status: "ready"; allowReview: boolean; visualizations: VisualizationSuggestion[] };

/**
 * Lazy 3D Explain tab content. Mounts (and fetches) only when the user
 * opens the tab, so reports that never need visualization cost nothing.
 */
export type VisualizeLab = {
  canonicalName?: string;
  test: string;
  value: number;
  unit?: string;
  ucumUnit?: string | null;
  canonicalValue?: number | null;
  confidence?: string | null;
  correctionCount?: number | null;
  normalization?: {
    unitConverted?: boolean | null;
    conversionFactor?: number | null;
    conversion?: string | null;
  } | null;
  original?: { value: number; unit?: string | null } | null;
  refMin?: number;
  refMax?: number;
  flag: "normal" | "high" | "low" | "unknown";
};

/**
 * Lazy 3D Explain tab content. Mounts (and fetches) only when the user
 * opens the tab, so reports that never need visualization cost nothing.
 */
export default function ReportVisualize({
  reportId,
  summary,
  labs = [],
}: {
  reportId: string;
  summary: string;
  labs?: VisualizeLab[];
}) {
  const [state, setState] = useState<LoadState>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [active, setActive] = useState(0);
  const [manualOrgan, setManualOrgan] = useState<OrganId | "">("");
  const [detail, setDetail] = useState<"simple" | "detailed">("simple");

  useEffect(() => {
    let cancelled = false;
    setState({ status: "loading" });
    setActive(0);
    setManualOrgan("");
    fetch("/api/visualize", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ reportId }),
    })
      .then(async (response) => {
        const data = (await response.json().catch(() => ({}))) as VisualizeResponse;
        if (cancelled) return;
        if (!response.ok) {
          setState({
            status: "error",
            message: data.error || "3D explanation could not be loaded",
            upgradeUrl: data.upgradeUrl,
          });
          return;
        }
        setState({
          status: "ready",
          allowReview:
            data.allowReview === true &&
            ["localhost", "127.0.0.1", "[::1]"].includes(window.location.hostname),
          visualizations: data.visualizations ?? [],
        });
      })
      .catch(() => {
        if (!cancelled)
          setState({ status: "error", message: "3D explanation could not be loaded" });
      });
    return () => {
      cancelled = true;
    };
  }, [reportId, attempt]);

  if (state.status === "loading") {
    return (
      <div className="space-y-4" aria-busy="true" aria-label="Loading 3D explanation">
        <Skeleton className="h-5 w-56" />
        <Skeleton className="h-72 w-full" />
        <Skeleton className="h-4 w-full" />
      </div>
    );
  }

  if (state.status === "error") {
    return (
      <div className="rounded-2xl border border-amber-300 bg-amber-50 p-6">
        <p className="text-sm text-amber-950">{state.message}</p>
        {state.upgradeUrl ? (
          <a
            href={state.upgradeUrl}
            className="mt-4 inline-block rounded-md bg-brand-teal px-4 py-2 text-sm font-semibold text-white hover:bg-brand-teal-deep"
          >
            View plans
          </a>
        ) : (
          <button
            type="button"
            onClick={() => setAttempt((n) => n + 1)}
            className="mt-4 rounded-md bg-brand-teal px-4 py-2 text-sm font-semibold text-white hover:bg-brand-teal-deep"
          >
            Retry
          </button>
        )}
      </div>
    );
  }

  const caption = toCaptionExcerpt(summary, 320);
  const abnormalLabs = labs.filter((lab) => lab.flag === "high" || lab.flag === "low");
  const manualSuggestion: VisualizationSuggestion | null = manualOrgan
    ? {
        organId: manualOrgan,
        subRegion: null,
        relatedTo: null,
        confidence: 0,
        evidence: [],
        laterality: "unknown",
      }
    : null;
  const current = manualSuggestion ?? state.visualizations[active];
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Report topics">
        {state.visualizations.map((suggestion, index) => (
          <button
            type="button"
            key={suggestion.organId}
            aria-pressed={!manualOrgan && index === active}
            className="rounded-lg border border-brand-line px-3 py-2 text-sm font-medium text-brand-ink-soft aria-pressed:border-brand-teal aria-pressed:bg-brand-mint aria-pressed:text-brand-teal-deep"
            onClick={() => {
              setActive(index);
              setManualOrgan("");
            }}
          >
            {ORGAN_DISPLAY_NAMES[suggestion.organId]}
          </button>
        ))}
        <Select value={manualOrgan} onValueChange={(value) => setManualOrgan(value as OrganId)}>
          <SelectTrigger
            aria-label="Choose an organ to explore"
            className="min-w-0 sm:ml-auto sm:w-auto"
          >
            <SelectValue placeholder="Explore anatomy…" />
          </SelectTrigger>
          <SelectContent>
            {ORGAN_IDS.map((organId) => (
              <SelectItem key={organId} value={organId}>
                {ORGAN_DISPLAY_NAMES[organId]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      {current ? (
        <OrganCompare
          key={[reportId, current.organId, manualOrgan, current.subRegion].join("-")}
          entry={getOrganModel(current.organId)}
          allowReview={state.allowReview}
          suggestion={current}
          manual={!!manualOrgan}
          caption={caption}
          allowTranslate
          labs={abnormalLabs}
        />
      ) : (
        <div className="space-y-2 rounded-xl border border-brand-line p-4">
          <h3 className="font-semibold">No specific organ matched</h3>
          <p className="text-sm text-brand-muted">
            Choose an organ to explore its anatomy. Your report and lab results are still available
            in the other tabs.
          </p>
          <p className="text-xs">{VISUALIZATION_COPY.disclaimer}</p>
        </div>
      )}
      {!manualOrgan && (
        <>
          <div
            className="flex items-center gap-1"
            role="group"
            aria-label="Explanation detail level"
          >
            {(["simple", "detailed"] as const).map((option) => (
              <button
                key={option}
                type="button"
                onClick={() => setDetail(option)}
                aria-pressed={detail === option}
                className={`rounded-full px-3 py-1 font-mono text-[11px] font-semibold capitalize ${
                  detail === option
                    ? "bg-primary text-primary-foreground"
                    : "border border-brand-line bg-card text-brand-muted hover:bg-brand-paper"
                }`}
              >
                {option === "simple" ? "Simple view" : "Detailed view"}
              </button>
            ))}
          </div>
          {detail === "detailed" && (
            <div className="space-y-4 rounded-2xl border border-brand-line bg-card p-5 shadow-sm">
              <div className="text-sm leading-7 text-brand-ink-soft">
                <Markdown>{summary}</Markdown>
              </div>
              {abnormalLabs.length > 0 ? (
                <div>
                  <p className="font-mono text-[11px] uppercase tracking-wider text-brand-muted">
                    Abnormal results ({abnormalLabs.length})
                  </p>
                  <ul className="mt-2 space-y-1 text-sm">
                    {abnormalLabs.map((lab, index) => (
                      <li
                        key={`${lab.canonicalName || lab.test}-${index}`}
                        className="flex items-center justify-between gap-2"
                      >
                        <span className="font-medium">{lab.canonicalName || lab.test}</span>
                        <span className="font-mono text-xs text-brand-muted">
                          <LabValue
                            value={lab.value}
                            unit={lab.unit}
                            original={lab.original}
                            ucumUnit={lab.ucumUnit}
                            canonicalValue={lab.canonicalValue}
                            confidence={lab.confidence}
                            correctionCount={lab.correctionCount}
                            normalization={lab.normalization}
                          />{" "}
                          · {printedRange(lab)} ·{" "}
                          <strong
                            className={lab.flag === "high" ? "text-rose-700" : "text-amber-700"}
                          >
                            {lab.flag}
                          </strong>
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : (
                <p className="text-sm text-brand-muted">No results are flagged high or low here.</p>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}
