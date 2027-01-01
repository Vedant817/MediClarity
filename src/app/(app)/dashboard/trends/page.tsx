"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  ArrowDownRight,
  ArrowUpRight,
  LineChart as LineChartIcon,
  Minus,
  Pin,
  PinOff,
  Trash2,
} from "lucide-react";
import Link from "next/link";
import TrendChart from "@/components/labs/TrendChart";
import LabValue from "@/components/LabValue";
import PaywallCard from "@/components/PaywallCard";
import AiDisclaimer from "@/components/AiDisclaimer";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { NativeSelect } from "@/components/ui/native-select";
import {
  buildSeries,
  bundleRows,
  CHRONIC_BUNDLES,
  dayInTimeZone,
  deltaFor,
  seriesContextNotes,
  type TrendSeries,
} from "@/lib/trend-series";
import { withSubjectParam } from "@/lib/active-subject";
import { roundConvertedDisplay } from "@/lib/lab-display";
import type { CompareRow, ReportComparison } from "@/lib/report-compare";

type ReportOption = {
  _id: string;
  reportDate?: string | null;
  createdAt?: string;
  sourceLab?: string | null;
};

type ComparisonResponse = ReportComparison & {
  olderId: string;
  newerId: string;
  swapped: boolean;
};

type Lab = {
  id: string;
  reportId: string;
  test: string;
  canonicalName: string;
  value: number;
  unit: string | null;
  ucumUnit?: string | null;
  canonicalValue?: number | null;
  confidence?: string | null;
  original?: { value: number; unit?: string | null; refMin?: number; refMax?: number } | null;
  refMin: number | null;
  refMax: number | null;
  flag: "normal" | "high" | "low" | "unknown";
  date: string;
  uploadedAt?: string | null;
  source: string;
  sourceLab: string | null;
  sourceCountry: string | null;
  localCode?: string | null;
  loinc?: string | null;
  referenceRangeSource: "lab_provided" | "not_provided";
  normalization: { unitConverted: boolean; conversion?: string };
  seriesKey: string;
};

// One formatter for the whole table: a formatter per row is measurable on a
// 500-row report list.
const DAY_FORMAT = new Intl.DateTimeFormat(undefined, {
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: "UTC",
});

function formatDay(day: string): string {
  if (!day) return "unknown date";
  return DAY_FORMAT.format(new Date(`${day}T00:00:00.000Z`));
}

function latestValue(series: TrendSeries): string {
  const latest = series.points[series.points.length - 1];
  const value = String(Number(latest.value.toFixed(2)));
  if (!series.unit) return value;
  return series.unit === "%" ? `${value}%` : `${value} ${series.unit}`;
}

function rangeCell(lab: Lab): string {
  if (lab.referenceRangeSource !== "lab_provided") return "Not printed";
  // One axis for both bounds and the unit: the original pair when present,
  // otherwise the stored pair in the stored unit.
  const hasOriginal = lab.original?.refMin != null || lab.original?.refMax != null;
  const min = hasOriginal ? lab.original?.refMin : lab.refMin;
  const max = hasOriginal ? lab.original?.refMax : lab.refMax;
  const unit = (hasOriginal ? lab.original?.unit : lab.unit) ?? "";
  const low = min ?? "–";
  const high = max ?? "–";
  return `${low}–${high} ${unit}`.trim();
}

/** Descriptive range status; never the lab's flag word on its own. */
function rangeStatus(lab: Lab): { label: string; outside: boolean; notProvided: boolean } {
  if (lab.referenceRangeSource !== "lab_provided" || (lab.refMin == null && lab.refMax == null)) {
    return { label: "not provided", outside: false, notProvided: true };
  }
  const outside =
    (lab.refMin != null && lab.value < lab.refMin) ||
    (lab.refMax != null && lab.value > lab.refMax);
  return { label: outside ? "outside range" : "within range", outside, notProvided: false };
}

export default function TrendsPage() {
  const [labs, setLabs] = useState<Lab[]>([]);
  const [selected, setSelected] = useState("");
  const [bundle, setBundle] = useState(CHRONIC_BUNDLES[0].id);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [reportOptions, setReportOptions] = useState<ReportOption[]>([]);
  const [compareFrom, setCompareFrom] = useState("");
  const [compareTo, setCompareTo] = useState("");
  const [comparison, setComparison] = useState<ComparisonResponse | null>(null);
  const [compareError, setCompareError] = useState("");
  const [compareLoading, setCompareLoading] = useState(false);
  const [pinnedSeriesKeys, setPinnedSeriesKeys] = useState<string[]>([]);
  const [annotations, setAnnotations] = useState<Array<{ id: string; day: string; text: string }>>(
    [],
  );
  const [annotationDraft, setAnnotationDraft] = useState({
    day: dayInTimeZone(new Date()),
    text: "",
  });
  const [annotationError, setAnnotationError] = useState("");
  const [sourceInfo, setSourceInfo] = useState<{
    labId: string;
    reportId: string;
    located: boolean;
    page: number | null;
    quote: string | null;
    corrected: boolean;
  } | null>(null);
  const [sourceLoading, setSourceLoading] = useState(false);
  const [sourceGone, setSourceGone] = useState(false);
  const [upgradeRequired, setUpgradeRequired] = useState(false);

  const selectSeries = (key: string) => {
    setSelected(key);
    const url = new URL(window.location.href);
    url.searchParams.set("series", key);
    window.history.replaceState(null, "", url);
  };

  const loadLabs = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setError("");
    setUpgradeRequired(false);
    try {
      // T01: follow stable cursor pages until the server reports no
      // more rows (bounded at 20 pages = 10k rows). The previous
      // single 500-row fetch silently truncated long histories.
      const result: Lab[] = [];
      let cursor: string | null = null;
      for (let page = 0; page < 20; page += 1) {
        const response = await fetch(
          withSubjectParam(cursor ? `/api/labs?cursor=${encodeURIComponent(cursor)}` : "/api/labs"),
          {
            signal,
          },
        );
        if (!response.ok) {
          if (response.status === 402) setUpgradeRequired(true);
          const body = (await response.json().catch(() => null)) as { error?: string } | null;
          throw new Error(
            response.status === 401
              ? "Sign in to view lab trends."
              : response.status === 402
                ? "Lab trends are included with Pro and Lab plans."
                : response.status === 403
                  ? (body?.error ?? "Access to lab trends is restricted by your privacy settings.")
                  : "Lab results could not be loaded.",
          );
        }
        const data = (await response.json()) as {
          labs: Lab[];
          nextCursor: string | null;
          hasMore: boolean;
        };
        result.push(...data.labs);
        if (!data.hasMore || !data.nextCursor) break;
        cursor = data.nextCursor;
      }
      setLabs(result);
      const series = buildSeries(result);
      const busiest = [...series].sort((a, b) => b.points.length - a.points.length)[0];
      // T04: restore the series filter from the URL when returning
      // from a source deep link.
      const paramSeries = new URLSearchParams(window.location.search).get("series");
      setSelected(
        paramSeries && series.some((s) => s.key === paramSeries)
          ? paramSeries
          : (busiest?.key ?? ""),
      );
    } catch (reason) {
      if ((reason as { name?: string })?.name === "AbortError") return;
      setError(reason instanceof Error ? reason.message : "Lab results could not be loaded.");
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void loadLabs(controller.signal);
    return () => controller.abort();
  }, [loadLabs]);

  // T02: report choices for the two-report comparison. The list is
  // newest-first; defaults pick the two most recent reports.
  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        // Bounded pages (100/page), followed to completion so older
        // reports stay selectable for comparison (F-SU-182).
        const list: ReportOption[] = [];
        let cursor: string | null = null;
        for (let page = 0; page < 20; page += 1) {
          const url = withSubjectParam(
            `/api/reports/getReports?limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`,
          );
          const response = await fetch(url, { signal: controller.signal });
          if (!response.ok) break;
          const data = await response.json();
          list.push(...((data?.reports ?? []) as ReportOption[]));
          cursor = data?.nextCursor ?? null;
          if (!data?.hasMore || !cursor) break;
        }
        setReportOptions(list);
        if (list[0]) setCompareTo(String(list[0]._id));
        if (list[1]) setCompareFrom(String(list[1]._id));
      } catch {
        // options are best-effort (comparison picker only)
      }
    })();
    return () => controller.abort();
  }, []);

  const runCompare = async () => {
    if (!compareFrom || !compareTo || compareFrom === compareTo || compareLoading) return;
    setCompareLoading(true);
    setCompareError("");
    try {
      const response = await fetch(
        `/api/reports/compare?from=${encodeURIComponent(compareFrom)}&to=${encodeURIComponent(compareTo)}`,
      );
      const data = (await response.json().catch(() => ({}))) as ComparisonResponse & {
        error?: string;
      };
      if (!response.ok) {
        throw new Error(
          response.status === 402
            ? "Lab trends are included with Pro and Lab plans."
            : (data.error ?? "Comparison could not be loaded."),
        );
      }
      setComparison(data);
    } catch (reason) {
      setComparison(null);
      setCompareError(reason instanceof Error ? reason.message : "Comparison could not be loaded.");
    } finally {
      setCompareLoading(false);
    }
  };

  // T08: pinned series load once; toggle persists server-side.
  useEffect(() => {
    const controller = new AbortController();
    void fetch("/api/trends/pins", { signal: controller.signal })
      .then((response) => (response.ok ? response.json() : null))
      .then((data) => {
        if (Array.isArray(data?.pinnedSeriesKeys)) setPinnedSeriesKeys(data.pinnedSeriesKeys);
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, []);

  const togglePin = async (key: string) => {
    const pinned = pinnedSeriesKeys.includes(key);
    const previous = pinnedSeriesKeys;
    setPinnedSeriesKeys((prev) => (pinned ? prev.filter((k) => k !== key) : [...prev, key]));
    try {
      const response = await fetch("/api/trends/pins", {
        method: pinned ? "DELETE" : "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ seriesKey: key }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "Could not update pinned tests.");
      if (Array.isArray(data.pinnedSeriesKeys)) setPinnedSeriesKeys(data.pinnedSeriesKeys);
    } catch {
      setPinnedSeriesKeys(previous);
    }
  };

  // T07: annotations for the selected series.
  useEffect(() => {
    if (!selected) return;
    const controller = new AbortController();
    void fetch(`/api/trends/annotations?seriesKey=${encodeURIComponent(selected)}`, {
      signal: controller.signal,
    })
      .then((response) => (response.ok ? response.json() : null))
      .then((data) => {
        if (Array.isArray(data?.annotations)) setAnnotations(data.annotations);
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [selected]);

  const addAnnotation = async () => {
    if (!selected || !annotationDraft.text.trim()) return;
    setAnnotationError("");
    try {
      const response = await fetch("/api/trends/annotations", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          seriesKey: selected,
          day: annotationDraft.day,
          text: annotationDraft.text.trim(),
        }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "Could not save your note.");
      setAnnotationDraft((d) => ({ ...d, text: "" }));
      const listed = await fetch(
        `/api/trends/annotations?seriesKey=${encodeURIComponent(selected)}`,
      ).then((r) => (r.ok ? r.json() : null));
      if (Array.isArray(listed?.annotations)) setAnnotations(listed.annotations);
    } catch (reason) {
      setAnnotationError(reason instanceof Error ? reason.message : "Could not save your note.");
    }
  };

  const deleteAnnotation = async (id: string) => {
    try {
      const response = await fetch(`/api/trends/annotations?id=${encodeURIComponent(id)}`, {
        method: "DELETE",
      });
      if (!response.ok) throw new Error("Could not delete your note.");
      setAnnotations((prev) => prev.filter((a) => a.id !== id));
    } catch {
      setAnnotationError("Could not delete your note.");
    }
  };

  // T04: resolve a chart point to its exact source report/page.
  const handlePointActivate = async (point: { id: string }) => {
    setSourceLoading(true);
    setSourceGone(false);
    setSourceInfo(null);
    try {
      const response = await fetch(
        withSubjectParam(`/api/labs/${encodeURIComponent(point.id)}/source`),
      );
      if (response.status === 404) {
        setSourceGone(true);
        return;
      }
      if (!response.ok) throw new Error("Source could not be loaded");
      setSourceInfo(await response.json());
    } catch {
      setSourceGone(true);
    } finally {
      setSourceLoading(false);
    }
  };

  // T04: returning from a source deep link restores scroll position
  // (the series filter rides in the URL via selectSeries).
  useEffect(() => {
    if (loading || labs.length === 0) return;
    const saved = window.sessionStorage.getItem("mediclarity-trends-scroll");
    if (saved) {
      window.sessionStorage.removeItem("mediclarity-trends-scroll");
      requestAnimationFrame(() => window.scrollTo(0, Number(saved)));
    }
  }, [loading, labs.length]);

  const allSeries = useMemo(() => buildSeries(labs), [labs]);
  const series = useMemo(
    () => allSeries.find((item) => item.key === selected) ?? allSeries[0],
    [allSeries, selected],
  );
  const delta = useMemo(() => (series ? deltaFor(series) : null), [series]);
  const rows = useMemo(() => bundleRows(bundle, labs), [bundle, labs]);
  const activeBundle = CHRONIC_BUNDLES.find((item) => item.id === bundle);

  const reportLabel = (option: ReportOption) =>
    `${option.reportDate ? DAY_FORMAT.format(new Date(option.reportDate)) : "Unknown date"}${option.sourceLab ? ` · ${option.sourceLab}` : ""}`;
  const fmtCompareRow = (r: CompareRow) =>
    `${String(roundConvertedDisplay(r.value))}${r.unit ? ` ${r.unit}` : ""}`;

  return (
    <main className="min-w-0 flex-1 overflow-y-auto p-4 md:p-8">
      <div className="mx-auto max-w-6xl space-y-6">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-bold">
            <LineChartIcon className="h-6 w-6 text-brand-teal" /> Lab trends
          </h1>
          <p className="mt-1 text-sm text-brand-muted">
            Compare repeated measurements after transparent name and unit normalization. Each series
            is one test in one unit.
          </p>
        </div>

        {error && (
          <div
            className="flex flex-wrap items-center gap-2 rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-700"
            role="alert"
          >
            <AlertCircle className="h-4 w-4 shrink-0" />
            <span>{error}</span>
            {upgradeRequired ? (
              <Link className="ml-auto font-semibold underline" href="/pricing">
                View plans
              </Link>
            ) : (
              <Button
                variant="outline"
                size="sm"
                className="ml-auto"
                onClick={() => void loadLabs()}
              >
                Try again
              </Button>
            )}
          </div>
        )}
        {upgradeRequired && <PaywallCard feature="trends" />}
        {loading && <div className="h-64 animate-pulse rounded-2xl bg-muted" />}
        {!loading && !error && labs.length === 0 && (
          <div className="rounded-2xl border border-dashed p-10 text-center text-brand-muted">
            No structured lab results yet. Upload a lab report to begin.
          </div>
        )}

        {!loading && labs.length > 0 && series && (
          <>
            <Card>
              <CardHeader className="gap-4 md:flex-row md:items-end md:justify-between">
                <div>
                  <CardTitle>{series.label}</CardTitle>
                  <CardDescription>
                    {series.points.length} result{series.points.length === 1 ? "" : "s"} in{" "}
                    {series.unit ?? "the lab's reported unit"}
                    {series.unitConflict ? (
                      <span className="mt-1 block font-medium text-amber-700">
                        {series.units.length > 1
                          ? `Your reports print this test in different units (${series.units.join(", ")}). Values are shown in ${series.unit ?? "one unit"} in this chart; each report keeps its printed unit.`
                          : `Your reports also record this test in a different unit or form. This chart shows the ${series.unit ?? "reported-unit"} series; other results are grouped separately. Each report keeps its printed unit.`}
                      </span>
                    ) : null}
                    {seriesContextNotes(series).map((note) => (
                      <span key={note} className="mt-1 block font-medium text-amber-700">
                        {note}
                      </span>
                    ))}
                  </CardDescription>
                </div>
                <div className="flex items-start gap-2">
                  <NativeSelect
                    value={series.key}
                    onValueChange={selectSeries}
                    ariaLabel="Lab test"
                    className="w-full md:w-80"
                    placeholder="Choose a test"
                    options={allSeries.map((item) => ({
                      value: item.key,
                      label: item.label + " (" + (item.unit ?? "unitless") + ")",
                    }))}
                  />
                  <Button
                    variant="outline"
                    size="sm"
                    aria-pressed={pinnedSeriesKeys.includes(series.key)}
                    onClick={() => void togglePin(series.key)}
                  >
                    {pinnedSeriesKeys.includes(series.key) ? (
                      <PinOff className="h-4 w-4" aria-hidden />
                    ) : (
                      <Pin className="h-4 w-4" aria-hidden />
                    )}
                    {pinnedSeriesKeys.includes(series.key) ? "Pinned" : "Pin"}
                  </Button>
                </div>
              </CardHeader>
              <CardContent>
                {pinnedSeriesKeys.length > 0 && (
                  <div className="mb-3 flex flex-wrap gap-1.5" aria-label="Pinned tests">
                    {pinnedSeriesKeys.map((key) => {
                      const item = allSeries.find((s) => s.key === key);
                      if (!item) return null;
                      return (
                        <button
                          key={key}
                          type="button"
                          onClick={() => selectSeries(key)}
                          className="rounded-full border border-brand-line bg-brand-paper px-3 py-1 text-xs font-medium hover:border-brand-teal"
                        >
                          {item.label}
                        </button>
                      );
                    })}
                  </div>
                )}
                <TrendChart
                  points={series.points.map((point) => ({
                    ...point,
                    // A `not_provided` row's stray bounds are never shown.
                    refMin:
                      point.referenceRangeSource === "not_provided" ? null : (point.refMin ?? null),
                    refMax:
                      point.referenceRangeSource === "not_provided" ? null : (point.refMax ?? null),
                  }))}
                  unit={series.unit}
                  onPointActivate={(point) => void handlePointActivate(point)}
                />
                {delta && (
                  <div className="mt-4 rounded-lg border bg-brand-paper p-4">
                    <p className="flex items-center gap-2 text-sm font-medium text-brand-pine">
                      {delta.direction === "higher" ? (
                        <ArrowUpRight className="h-4 w-4" aria-hidden />
                      ) : delta.direction === "lower" ? (
                        <ArrowDownRight className="h-4 w-4" aria-hidden />
                      ) : (
                        <Minus className="h-4 w-4" aria-hidden />
                      )}
                      {delta.headline}
                    </p>
                    <p className="mt-1 text-xs text-brand-muted">{delta.rangeCopy}</p>
                  </div>
                )}
                {(sourceLoading || sourceInfo || sourceGone) && (
                  <div
                    className="mt-3 rounded-lg border border-brand-line bg-brand-paper p-4 text-sm"
                    role="status"
                  >
                    {sourceLoading && (
                      <p className="text-brand-muted">
                        Finding this result in the original report…
                      </p>
                    )}
                    {sourceGone && (
                      <p className="text-brand-muted">
                        This result is no longer available in your reports.
                      </p>
                    )}
                    {sourceInfo && (
                      <>
                        {sourceInfo.located ? (
                          <p>
                            From page {sourceInfo.page} of the original report
                            {sourceInfo.quote ? (
                              <>
                                : <q className="font-medium">{sourceInfo.quote}</q>
                              </>
                            ) : null}
                            {sourceInfo.corrected ? " · Corrected by you" : ""}
                          </p>
                        ) : (
                          <p className="text-brand-muted">
                            We could not locate this value in the original report image — it was
                            read from a scan or photo.
                          </p>
                        )}
                        <Link
                          href={`/dashboard/reports?report=${sourceInfo.reportId}&lab=${sourceInfo.labId}`}
                          className="mt-1 inline-block font-semibold text-brand-teal underline"
                          onClick={() => {
                            window.sessionStorage.setItem(
                              "mediclarity-trends-scroll",
                              String(window.scrollY),
                            );
                          }}
                        >
                          Open in Reports
                        </Link>
                      </>
                    )}
                  </div>
                )}
                <div className="mt-4 rounded-lg border border-brand-line bg-brand-paper p-4">
                  <h3 className="text-sm font-semibold">Your notes for this test</h3>
                  <p className="mt-0.5 text-xs text-brand-muted">
                    Events you noted yourself (visits, medication changes). These are your words,
                    not medical interpretation.
                  </p>
                  {annotations.length > 0 && (
                    <ul className="mt-2 space-y-1 text-sm">
                      {annotations.map((a) => (
                        <li key={a.id} className="flex items-center gap-2">
                          <span className="font-mono text-xs text-brand-muted">{a.day}</span>
                          <span className="flex-1">{a.text}</span>
                          <button
                            type="button"
                            aria-label={`Delete note from ${a.day}`}
                            className="text-brand-muted hover:text-red-700"
                            onClick={() => void deleteAnnotation(a.id)}
                          >
                            <Trash2 className="h-4 w-4" aria-hidden />
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <input
                      type="date"
                      aria-label="Note date"
                      className="rounded-md border border-input bg-transparent px-2 py-1 text-sm"
                      value={annotationDraft.day}
                      onChange={(e) => setAnnotationDraft((d) => ({ ...d, day: e.target.value }))}
                    />
                    <input
                      aria-label="Note text"
                      className="w-64 rounded-md border border-input bg-transparent px-2 py-1 text-sm"
                      placeholder="e.g. Started a new medicine today"
                      maxLength={280}
                      value={annotationDraft.text}
                      onChange={(e) => setAnnotationDraft((d) => ({ ...d, text: e.target.value }))}
                    />
                    <Button
                      size="sm"
                      disabled={!annotationDraft.text.trim() || !annotationDraft.day}
                      onClick={() => void addAnnotation()}
                    >
                      Add note
                    </Button>
                  </div>
                  {annotationError && (
                    <p role="alert" className="mt-1 text-xs text-red-700">
                      {annotationError}
                    </p>
                  )}
                </div>
                <p className="mt-3 text-xs text-brand-muted">
                  Vertical bars show each report&apos;s own range in the series unit; ranges can
                  differ by lab, method, age and sex. MediClarity does not substitute a regional
                  clinical range.
                </p>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>Chronic panels</CardTitle>
                <CardDescription>
                  The tests commonly followed for a condition. Pick a panel, then a row to chart it.
                  Panels are shortcuts to your own results, not a care plan.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="flex flex-wrap gap-2" role="group" aria-label="Chronic panels">
                  {CHRONIC_BUNDLES.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      aria-pressed={bundle === item.id}
                      onClick={() => setBundle(item.id)}
                      className={`rounded-full border px-3 py-1 text-xs font-medium ${
                        bundle === item.id
                          ? "border-brand-teal bg-primary text-primary-foreground"
                          : "border-brand-line bg-card text-brand-ink-soft hover:bg-brand-paper"
                      }`}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
                <ul className="divide-y" aria-label={`${activeBundle?.label ?? ""} panel`}>
                  {rows.map((row) => {
                    const latest = row.series?.points[row.series.points.length - 1];
                    const rowDelta = row.series ? deltaFor(row.series) : null;
                    return (
                      <li key={row.label}>
                        <button
                          type="button"
                          disabled={!row.series}
                          onClick={() => row.series && selectSeries(row.series.key)}
                          className="flex w-full flex-wrap items-center gap-x-4 gap-y-1 py-3 text-left text-sm enabled:hover:text-brand-teal-deep disabled:text-brand-muted"
                        >
                          <span className="w-40 font-medium">{row.label}</span>
                          {latest ? (
                            <>
                              <span className="font-mono">{latestValue(row.series!)}</span>
                              <span className="text-xs text-brand-muted">
                                {formatDay(dayInTimeZone(latest.date))}
                              </span>
                              {rowDelta && rowDelta.direction !== "unchanged" && (
                                <span className="text-xs text-brand-muted">
                                  {rowDelta.direction} than last time
                                </span>
                              )}
                            </>
                          ) : (
                            <span className="text-xs">Not in your records yet</span>
                          )}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>Unified results</CardTitle>
                <CardDescription>
                  Original values remain stored for provenance. Converted values show their
                  conversion below. Dates are the report date in Asia/Kolkata; the upload date is
                  shown when it differs.
                </CardDescription>
              </CardHeader>
              <CardContent className="overflow-x-auto">
                <table className="w-full min-w-[760px] text-left text-sm">
                  <thead className="border-b text-xs uppercase text-brand-muted">
                    <tr>
                      <th className="py-3">Report date</th>
                      <th>Test</th>
                      <th>Result</th>
                      <th>Reported range</th>
                      <th>Range status</th>
                      <th>Source</th>
                    </tr>
                  </thead>
                  <tbody>
                    {labs.map((lab) => {
                      const reportDay = dayInTimeZone(lab.date);
                      const uploadDay = lab.uploadedAt ? dayInTimeZone(lab.uploadedAt) : "";
                      const status = rangeStatus(lab);
                      return (
                        <tr key={lab.id} className="border-b">
                          <td className="py-3">
                            {formatDay(reportDay)}
                            {uploadDay && uploadDay !== reportDay && (
                              <div className="text-xs text-brand-muted">
                                uploaded {formatDay(uploadDay)}
                              </div>
                            )}
                          </td>
                          <td>
                            <div className="font-medium">{lab.canonicalName}</div>
                            {lab.test !== lab.canonicalName && (
                              <div className="text-xs text-brand-muted">printed: {lab.test}</div>
                            )}
                          </td>
                          <td>
                            <LabValue
                              value={lab.value}
                              unit={lab.unit}
                              original={lab.original}
                              ucumUnit={lab.ucumUnit}
                              canonicalValue={lab.canonicalValue}
                              confidence={lab.confidence}
                            />
                            {lab.confidence ? (
                              <div className="mt-0.5 text-[10px] font-normal text-brand-muted">
                                {lab.confidence === "text"
                                  ? "From PDF text"
                                  : lab.confidence === "corrected"
                                    ? "Corrected by you"
                                    : "Read from photo/scan — verify"}
                              </div>
                            ) : null}
                            {lab.normalization.unitConverted && (
                              <div className="text-xs text-brand-muted">
                                {lab.normalization.conversion}
                              </div>
                            )}
                          </td>
                          <td>{rangeCell(lab)}</td>
                          <td>
                            <Badge
                              variant={
                                status.notProvided
                                  ? "outline"
                                  : status.outside
                                    ? "destructive"
                                    : "secondary"
                              }
                            >
                              {status.label}
                            </Badge>
                          </td>
                          <td>
                            {lab.sourceLab ?? lab.source}
                            {lab.sourceCountry ? ` · ${lab.sourceCountry}` : ""}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </CardContent>
            </Card>
            <AiDisclaimer variant="trends" className="text-xs text-brand-muted" />
          </>
        )}

        {reportOptions.length >= 2 && (
          <section
            aria-label="Compare two reports"
            className="rounded-2xl border border-brand-line bg-card p-4"
          >
            <h2 className="text-lg font-semibold">Compare two reports</h2>
            <p className="mt-1 text-sm text-brand-muted">
              Only the same test in the same unit is compared numerically. Anything unverified or in
              a different unit is listed separately — never merged into a change.
            </p>
            <div className="mt-3 flex flex-wrap items-end gap-2">
              <NativeSelect
                value={compareFrom}
                onValueChange={setCompareFrom}
                ariaLabel="Earlier report"
                className="w-full sm:w-64"
                placeholder="Earlier report"
                options={reportOptions.map((r) => ({
                  value: String(r._id),
                  label: reportLabel(r),
                }))}
              />
              <NativeSelect
                value={compareTo}
                onValueChange={setCompareTo}
                ariaLabel="Later report"
                className="w-full sm:w-64"
                placeholder="Later report"
                options={reportOptions.map((r) => ({
                  value: String(r._id),
                  label: reportLabel(r),
                }))}
              />
              <Button
                size="sm"
                disabled={compareLoading || !compareFrom || !compareTo || compareFrom === compareTo}
                onClick={() => void runCompare()}
              >
                {compareLoading ? "Comparing…" : "Compare"}
              </Button>
            </div>
            {compareError && (
              <p role="alert" className="mt-3 text-sm text-red-700">
                {compareError}
              </p>
            )}
            {comparison && (
              <div className="mt-4 space-y-4 text-sm">
                {comparison.swapped && (
                  <p className="text-brand-muted">
                    Ordered by report date: the earlier report is shown first.
                  </p>
                )}
                {comparison.repeated.length > 0 && (
                  <div>
                    <h3 className="font-semibold">Changed between the two reports</h3>
                    <ul className="mt-1 space-y-1">
                      {comparison.repeated.map((pair) => (
                        <li key={pair.key}>
                          {pair.name}: {fmtCompareRow(pair.before)} → {fmtCompareRow(pair.after)}
                          {pair.change !== null && (
                            <span className="text-brand-muted">
                              {" "}
                              ({pair.change > 0 ? "+" : pair.change < 0 ? "−" : ""}
                              {String(roundConvertedDisplay(Math.abs(pair.change)))}
                              {pair.unit ? ` ${pair.unit}` : ""}, {pair.direction})
                            </span>
                          )}
                          {pair.contextChanges.map((note) => (
                            <span key={note} className="font-medium text-amber-700">
                              {" "}
                              {note}.
                            </span>
                          ))}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                {comparison.newlyPresent.length > 0 && (
                  <div>
                    <h3 className="font-semibold">Only in the later report</h3>
                    <ul className="mt-1 space-y-1">
                      {comparison.newlyPresent.map((r) => (
                        <li key={r.id}>
                          {r.canonicalName || r.test}: {fmtCompareRow(r)}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                {comparison.absentFromLatest.length > 0 && (
                  <div>
                    <h3 className="font-semibold">Only in the earlier report</h3>
                    <ul className="mt-1 space-y-1">
                      {comparison.absentFromLatest.map((r) => (
                        <li key={r.id}>
                          {r.canonicalName || r.test}: {fmtCompareRow(r)}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                {comparison.incompatible.length > 0 && (
                  <div>
                    <h3 className="font-semibold">Reported in different units — not compared</h3>
                    <ul className="mt-1 space-y-1">
                      {comparison.incompatible.map((pair) => (
                        <li key={pair.before.id}>
                          {pair.name}: {fmtCompareRow(pair.before)} → {fmtCompareRow(pair.after)}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                {comparison.needsReview.length > 0 && (
                  <div>
                    <h3 className="font-semibold">Needs review (could not be verified)</h3>
                    <ul className="mt-1 space-y-1">
                      {comparison.needsReview.map((item) => (
                        <li key={item.row.id}>
                          {item.row.canonicalName || item.row.test}: {fmtCompareRow(item.row)}
                          {item.counterpart
                            ? ` (other report: ${fmtCompareRow(item.counterpart)})`
                            : ""}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                {comparison.repeated.length === 0 &&
                  comparison.newlyPresent.length === 0 &&
                  comparison.absentFromLatest.length === 0 &&
                  comparison.incompatible.length === 0 &&
                  comparison.needsReview.length === 0 && (
                    <p className="text-brand-muted">No comparable results in these two reports.</p>
                  )}
              </div>
            )}
          </section>
        )}
      </div>
    </main>
  );
}
