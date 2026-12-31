"use client";

import { useState } from "react";
import { dayInTimeZone, pointStateLabel, segmentBreaks } from "@/lib/trend-series";

type TrendPoint = {
  id: string;
  value: number;
  date: string;
  flag: "normal" | "high" | "low" | "unknown";
  refMin: number | null;
  refMax: number | null;
  original?: {
    value: number;
    unit?: string | null;
    refMin?: number | null;
    refMax?: number | null;
  } | null;
  valueGrounded?: boolean | null;
  confidence?: string | null;
};

const width = 760;
const height = 280;
const padding = 42;

function day(iso: string): string {
  const istDay = dayInTimeZone(iso);
  if (!istDay) return iso;
  return new Date(`${istDay}T00:00:00.000Z`).toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
}

function monthLabel(iso: string): string {
  const istDay = dayInTimeZone(iso);
  if (!istDay) return "";
  return new Date(`${istDay}T00:00:00.000Z`).toLocaleDateString(undefined, {
    month: "short",
    year: "2-digit",
    timeZone: "UTC",
  });
}

export default function TrendChart({
  points,
  unit,
  onPointActivate,
}: {
  points: TrendPoint[];
  unit: string | null;
  /** T04: fired when a point is clicked or keyboard-activated. */
  onPointActivate?: (point: TrendPoint) => void;
}) {
  const ordered = [...points].sort(
    (a, b) => new Date(a.date).valueOf() - new Date(b.date).valueOf(),
  );
  const [selectedId, setSelectedId] = useState<string | null>(null);
  if (ordered.length < 2) {
    return (
      <div className="grid h-64 place-items-center rounded-lg border border-dashed text-sm text-brand-muted">
        Upload another report with this test to see a trend.
      </div>
    );
  }
  const activePoint =
    ordered.find((point) => point.id === selectedId) ?? ordered[ordered.length - 1];

  const allValues = ordered.flatMap((point) =>
    [point.value, point.refMin, point.refMax].filter((value): value is number => value != null),
  );
  const min = Math.min(...allValues);
  const max = Math.max(...allValues);
  const span = max - min || Math.max(Math.abs(max), 1);
  const yMin = min - span * 0.12;
  const yMax = max + span * 0.12;
  const x = (index: number) => padding + index * ((width - padding * 2) / (ordered.length - 1));
  const y = (value: number) =>
    height - padding - ((value - yMin) / (yMax - yMin)) * (height - padding * 2);
  // T09: break the line across disproportionate gaps instead of
  // implying continuity through a long silence.
  const breaks = segmentBreaks(ordered);
  const segmentPaths: string[] = [];
  ordered.forEach((point, index) => {
    if (index === 0 || breaks[index]) segmentPaths.push(`M ${x(index)} ${y(point.value)}`);
    else segmentPaths[segmentPaths.length - 1] += ` L ${x(index)} ${y(point.value)}`;
  });

  return (
    <div className="overflow-x-auto">
      <svg viewBox={`0 0 ${width} ${height}`} className="min-w-[620px]" role="img">
        <title>{`Lab trend in ${unit ?? "reported units"}`}</title>
        <desc>
          One point per report. Vertical bars show the range of each report&apos;s own result in
          this chart&apos;s unit; they are not a single reference band.
        </desc>
        <line
          x1={padding}
          y1={height - padding}
          x2={width - padding}
          y2={height - padding}
          stroke="var(--border)"
        />
        <line x1={padding} y1={padding} x2={padding} y2={height - padding} stroke="var(--border)" />
        {ordered.map((point, index) => {
          const hasMin = point.refMin != null;
          const hasMax = point.refMax != null;
          const low = point.refMin ?? point.value;
          const high = point.refMax ?? point.value;
          const rangeLabel =
            hasMin && hasMax
              ? `Range at this report: ${point.refMin}–${point.refMax}`
              : hasMin
                ? `Range at this report: at least ${point.refMin}`
                : `Range at this report: at most ${point.refMax}`;
          return hasMin || hasMax ? (
            <line
              key={`range-${point.id}`}
              x1={x(index)}
              x2={x(index)}
              y1={y(high)}
              y2={y(low)}
              stroke="var(--muted-foreground)"
              strokeWidth="10"
              strokeLinecap="round"
              opacity="0.28"
            >
              <title>{`${rangeLabel} ${unit ?? ""}`}</title>
            </line>
          ) : null;
        })}
        {segmentPaths.map((d, i) => (
          <path key={i} d={d} fill="none" stroke="var(--chart-1)" strokeWidth="3" />
        ))}
        {ordered.map((point, index) => {
          const printed =
            point.original && point.original.value !== point.value
              ? ` · printed ${point.original.value} ${point.original.unit ?? ""}`
              : "";
          const label = `${day(point.date)}: ${point.value} ${unit ?? ""}${printed} · ${pointStateLabel(point)}`;
          const isSelected = point.id === activePoint.id;
          return (
            <g
              key={point.id}
              role="button"
              tabIndex={0}
              aria-label={label}
              onClick={() => {
                setSelectedId(point.id);
                onPointActivate?.(point);
              }}
              onFocus={() => setSelectedId(point.id)}
              onKeyDown={(event) => {
                if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault();
                  setSelectedId(point.id);
                  onPointActivate?.(point);
                }
              }}
              className="cursor-pointer focus:outline-none"
            >
              <circle
                cx={x(index)}
                cy={y(point.value)}
                r={isSelected ? "10" : "8"}
                fill="transparent"
              />
              <circle
                cx={x(index)}
                cy={y(point.value)}
                r={isSelected ? "7.5" : "6"}
                stroke={isSelected ? "var(--foreground)" : "none"}
                strokeWidth={isSelected ? "2" : "0"}
                fill={
                  point.flag === "normal"
                    ? "var(--chart-1)"
                    : point.flag === "unknown"
                      ? "var(--chart-5)"
                      : "var(--destructive)"
                }
              >
                <title>{label}</title>
              </circle>
              <text
                x={x(index)}
                y={height - 18}
                textAnchor="middle"
                className="fill-brand-muted text-xs"
              >
                {monthLabel(point.date)}
              </text>
            </g>
          );
        })}
        <text x={8} y={18} className="fill-brand-muted text-xs">
          {unit ?? "value"}
        </text>
      </svg>
      <p className="mt-2 text-xs text-brand-muted" role="status" aria-live="polite">
        Selected: <span className="font-medium text-brand-pine">{day(activePoint.date)}</span> ·{" "}
        <span className="font-mono">
          {activePoint.value} {unit ?? ""}
        </span>
        {activePoint.refMin != null || activePoint.refMax != null
          ? ` · printed range ${activePoint.refMin ?? "–"}–${activePoint.refMax ?? "–"}`
          : " · range not provided"}
      </p>
    </div>
  );
}
