"use client";

// F07 personal medical glossary (Stage 3): reviewed general
// education, kept visually and structurally separate from the
// reader's own latest result (with the range their lab printed).

import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

type Candidate = {
  kind: string;
  term: string;
  fullName: string;
  explanation: {
    text: string;
    levelUsed: string;
    levelNote: string | null;
    languageNote: string | null;
    commonlyPrintedUnits: string[];
    source: { label: string; url: string | null; path: string | null };
    review: { status: string; reviewer: string | null; reviewedAt: string | null };
  } | null;
  educationNote: string;
  analyte: {
    canonicalName: string;
    displayName: string;
    loincLongName: string | null;
    localCode: string;
  } | null;
  personal: {
    labId: string;
    reportId: string;
    canonicalName: string;
    value: number;
    unit: string | null;
    flag: string | null;
    date: string | null;
    rangeState: string;
    rangeLabel: string;
  } | null;
  relatedTerms: Array<{ slug: string; term: string }>;
  suggestedQuestions: string[];
};

type BrowseEntry = { slug: string; term: string; fullName: string; aliases: string[] };

const LEVELS = ["simple", "standard", "detailed"] as const;
type Level = (typeof LEVELS)[number];

export default function GlossaryPage() {
  const [disabled, setDisabled] = useState(false);
  const [error, setError] = useState("");
  const [term, setTerm] = useState("");
  const [level, setLevel] = useState<Level>("standard");
  const [candidates, setCandidates] = useState<Candidate[] | null>(null);
  const [browse, setBrowse] = useState<BrowseEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const didInit = useRef(false);

  const search = useCallback(async (value: string, activeLevel: Level) => {
    setLoading(true);
    setError("");
    try {
      const params = new URLSearchParams({ level: activeLevel });
      if (value.trim()) params.set("term", value.trim());
      const res = await fetch(`/api/glossary?${params.toString()}`);
      const data = (await res.json().catch(() => ({}))) as {
        candidates?: Candidate[];
        entries?: BrowseEntry[];
        feature?: string;
        error?: string;
      };
      if (res.status === 404 && data.feature === "glossary") {
        setDisabled(true);
        return;
      }
      if (!res.ok) throw new Error(data.error || "Could not load the glossary.");
      if (value.trim()) {
        setCandidates(data.candidates ?? []);
      } else {
        setBrowse(data.entries ?? []);
        setCandidates(null);
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not load the glossary.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (didInit.current) return;
    didInit.current = true;
    const initial = new URLSearchParams(window.location.search).get("term") ?? "";
    setTerm(initial);
    void search(initial, "standard");
  }, [search]);

  function runSearch(value: string) {
    const query = value.trim() ? `?term=${encodeURIComponent(value.trim())}` : "";
    window.history.replaceState(null, "", `${window.location.pathname}${query}`);
    void search(value, level);
  }

  if (disabled) {
    return (
      <div className="container mx-auto p-4">
        <h1 className="text-2xl font-bold mb-4">Medical glossary</h1>
        <p role="alert" className="text-sm text-brand-muted">
          The glossary is not enabled yet. Report explainers on your results keep working as before.
        </p>
      </div>
    );
  }

  return (
    <div className="container mx-auto max-w-3xl space-y-4 p-4">
      <div>
        <h1 className="text-2xl font-bold">Medical glossary</h1>
        <p className="mt-1 text-sm text-brand-muted">
          Plain-language explanations of common tests, separate from your own results. When you
          search a test you have, we also show your latest result with the range your lab printed.
        </p>
      </div>

      <div className="flex flex-wrap items-end gap-2">
        <label className="text-sm">
          Term
          <Input
            aria-label="Glossary term"
            placeholder="e.g. TSH, HbA1c, vitamin D"
            value={term}
            onChange={(e) => setTerm(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") runSearch(term);
            }}
            className="mt-1 w-72"
          />
        </label>
        <Button disabled={loading} onClick={() => runSearch(term)}>
          {loading ? "Searching…" : "Search"}
        </Button>
        <div role="radiogroup" aria-label="Explanation level" className="flex gap-1 pb-1">
          {LEVELS.map((option) => (
            <Button
              key={option}
              type="button"
              size="sm"
              variant={level === option ? "default" : "outline"}
              aria-checked={level === option}
              role="radio"
              onClick={() => {
                setLevel(option);
                void search(term, option);
              }}
            >
              {option[0].toUpperCase() + option.slice(1)}
            </Button>
          ))}
        </div>
      </div>

      {error && (
        <p role="alert" className="text-sm text-rose-700">
          {error}
        </p>
      )}

      {candidates === null && browse.length > 0 && (
        <section aria-label="All glossary terms">
          <h2 className="mb-2 font-semibold">Browse terms</h2>
          <ul className="space-y-2">
            {browse.map((entry) => (
              <li key={entry.slug}>
                <button
                  type="button"
                  className="text-left font-medium text-brand-teal hover:underline"
                  onClick={() => {
                    setTerm(entry.term);
                    runSearch(entry.term);
                  }}
                >
                  {entry.fullName}
                </button>
                {entry.aliases.length > 0 && (
                  <span className="ml-2 text-xs text-brand-muted">
                    also: {entry.aliases.slice(0, 4).join(", ")}
                  </span>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      {candidates !== null && candidates.length === 0 && (
        <p role="status" className="text-sm text-brand-muted">
          We could not match “{term}” to a reviewed term or a recognised test. Try the full name or
          a common abbreviation.
        </p>
      )}

      {candidates !== null && candidates.length > 1 && (
        <p role="status" className="text-sm text-brand-muted">
          This can mean more than one thing — here are the matches; pick the one you meant.
        </p>
      )}

      {candidates?.map((candidate, index) => (
        <article
          key={`${candidate.kind}-${candidate.term}-${index}`}
          aria-label={`Glossary result for ${candidate.term}`}
          className="space-y-3 rounded-2xl border border-brand-line bg-card p-4"
        >
          <div>
            <h2 className="text-lg font-semibold">{candidate.term}</h2>
            <p className="text-sm text-brand-muted">{candidate.fullName}</p>
            {candidate.analyte && (
              <p className="mt-1 text-xs text-brand-muted">
                Recognised in records as {candidate.analyte.canonicalName}
                {candidate.analyte.loincLongName ? ` (${candidate.analyte.loincLongName})` : ""}
              </p>
            )}
          </div>

          {candidate.explanation ? (
            <section aria-label="General information" className="rounded-xl bg-background p-3">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-brand-muted">
                General information ({candidate.explanation.levelUsed})
              </h3>
              <p className="mt-1 text-sm">{candidate.explanation.text}</p>
              {candidate.explanation.levelNote && (
                <p className="mt-1 text-xs text-brand-muted">{candidate.explanation.levelNote}</p>
              )}
              {candidate.explanation.languageNote && (
                <p className="mt-1 text-xs text-brand-muted">
                  {candidate.explanation.languageNote}
                </p>
              )}
              {candidate.explanation.commonlyPrintedUnits.length > 0 && (
                <p className="mt-1 text-xs text-brand-muted">
                  Labs commonly print this in:{" "}
                  {candidate.explanation.commonlyPrintedUnits.join(", ")}
                </p>
              )}
              <p className="mt-2 text-xs text-brand-muted">
                Source:{" "}
                {candidate.explanation.source.path ? (
                  <a className="underline" href={candidate.explanation.source.path}>
                    {candidate.explanation.source.label}
                  </a>
                ) : (
                  candidate.explanation.source.label
                )}
                {candidate.explanation.review.reviewedAt
                  ? ` · reviewed ${candidate.explanation.review.reviewedAt.slice(0, 10)}`
                  : ""}
              </p>
            </section>
          ) : (
            <p className="text-sm text-brand-muted">{candidate.educationNote}</p>
          )}
          {candidate.explanation && (
            <p className="text-xs text-brand-muted">{candidate.educationNote}</p>
          )}

          {candidate.personal ? (
            <section
              aria-label="Your latest result"
              className="rounded-xl border border-brand-teal/40 bg-brand-mint/40 p-3"
            >
              <h3 className="text-xs font-semibold uppercase tracking-wide text-brand-muted">
                Your latest result
              </h3>
              <p className="mt-1 text-sm">
                <strong>
                  {candidate.personal.value}
                  {candidate.personal.unit ? ` ${candidate.personal.unit}` : ""}
                </strong>
                {candidate.personal.date
                  ? ` · ${new Date(candidate.personal.date).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" })}`
                  : ""}
              </p>
              <p className="mt-1 text-sm text-brand-muted">
                Range on your report: {candidate.personal.rangeLabel}
              </p>
              <p className="mt-2 text-xs">
                <a
                  className="underline"
                  href={`/dashboard/reports?report=${candidate.personal.reportId}&lab=${candidate.personal.labId}`}
                >
                  Open this result in its report
                </a>
                {" · "}
                <a className="underline" href="/dashboard/trends">
                  See it in trends
                </a>
              </p>
            </section>
          ) : (
            candidate.analyte && (
              <p className="text-sm text-brand-muted">
                You have no recorded result for this test yet.
              </p>
            )
          )}

          {candidate.suggestedQuestions.length > 0 && (
            <section aria-label="Questions you could ask">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-brand-muted">
                Questions you could ask
              </h3>
              <ul className="mt-1 list-disc pl-5 text-sm">
                {candidate.suggestedQuestions.map((q) => (
                  <li key={q}>{q}</li>
                ))}
              </ul>
            </section>
          )}

          {candidate.relatedTerms.length > 0 && (
            <p className="text-xs text-brand-muted">
              Related:{" "}
              {candidate.relatedTerms.map((related, i) => (
                <span key={related.slug}>
                  {i > 0 ? ", " : ""}
                  <button
                    type="button"
                    className="underline"
                    onClick={() => {
                      setTerm(related.term);
                      runSearch(related.term);
                    }}
                  >
                    {related.term}
                  </button>
                </span>
              ))}
            </p>
          )}
        </article>
      ))}
    </div>
  );
}
