/**
 * Pure helpers for the printable doctor packet (jsPDF).
 * Kept UI-free so the parsing/normalization rules are unit-testable:
 * summaries are LLM markdown and routinely contain pipe tables,
 * unicode dashes/quotes, and emphasis markers that WinAnsi PDF
 * fonts cannot render.
 */
import { aiDisclaimer } from "./disclaimers.ts";
import { criticalValueDecision, toFiniteNumber, type CriticalLevel } from "./critical-values.ts";
import { NO_RANGE_COPY } from "./range-display.ts";
import { calendarDay } from "./report-date.ts";
import { seriesKeyOf } from "./trend-series.ts";

export type PacketBlock =
  | { kind: "heading"; text: string }
  | { kind: "paragraph"; text: string }
  | { kind: "bullet"; text: string; depth: number }
  | { kind: "table"; header: string[]; rows: string[][] };

const SEPARATOR_CELL = /^:?-{2,}:?$/;

function stripEmphasis(text: string): string {
  return text
    .replace(/\*\*(.+?)\*\*/g, "$1")
    .replace(/__([^_]+?)__/g, "$1")
    .replace(/[*_`]/g, "");
}

/**
 * Normalize a string to what jsPDF's built-in WinAnsi fonts can render.
 * Maps curly quotes/dashes/bullets to ASCII, converts non-breaking
 * spaces, and drops control characters that otherwise print as
 * missing glyphs or blow out line widths.
 */
export function cleanPacketText(value: unknown): string {
  if (typeof value !== "string") return "";
  return (
    value
      .replace(/\r\n?/g, "\n")
      .replace(/<br\s*\/?>/gi, "\n")
      // Only letter-led tags count as markup. A blanket strip eats
      // measurement comparators: "A <5 mg/L, B >12 mg/L" lost
      // "<5 mg/L, B >" and printed "A 12 mg/L" (R03).
      .replace(/<\/?[a-zA-Z][^>]*>/g, " ")
      .replace(/[\u201C\u201D]/g, '"')
      .replace(/[\u2018\u2019]/g, "'")
      .replace(/[\u2014\u2013]/g, "-")
      .replace(/\u2022/g, "-")
      // ≤/≥ and the Unicode minus are outside WinAnsi; map them to the
      // ASCII forms that preserve the printed meaning. <, >, ±, µ, ×
      // are WinAnsi-safe and pass through untouched.
      .replace(/\u2264/g, "<=")
      .replace(/\u2265/g, ">=")
      .replace(/\u2212/g, "-")
      .replace(/\u00A0/g, " ")
      .replace(/\t/g, " ")
      .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, "")
      .split("\n")
      .map((line) => stripEmphasis(line).replace(/ {2,}/g, " ").trimEnd())
      .join("\n")
      .trim()
  );
}

function splitPipeRow(line: string): string[] {
  const cells = line
    .trim()
    .split("|")
    .map((cell) => cell.trim());
  if (cells.length > 0 && cells[0] === "") cells.shift();
  if (cells.length > 0 && cells[cells.length - 1] === "") cells.pop();
  return cells;
}

function isSeparatorRow(cells: string[]): boolean {
  return cells.length > 0 && cells.every((cell) => SEPARATOR_CELL.test(cell));
}

function parseTableBlock(lines: string[]): { header: string[]; rows: string[][] } {
  const rows = lines
    .map(splitPipeRow)
    .filter((cells) => cells.length > 0 && !isSeparatorRow(cells));
  const [header = [], ...body] = rows;
  return { header, rows: body };
}

/**
 * Split an LLM markdown summary into renderable blocks. Pipe-table
 * blocks are returned as structured tables (callers may skip them
 * when structured lab rows already cover the same data); everything
 * else becomes headings, paragraphs, or bullets with no markdown
 * syntax left behind.
 */
export function splitSummaryBlocks(markdown: unknown): PacketBlock[] {
  if (typeof markdown !== "string" || !markdown.trim()) return [];
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  const blocks: PacketBlock[] = [];
  let paragraph: string[] = [];
  let table: string[] = [];

  const flushParagraph = () => {
    const text = cleanPacketText(paragraph.join(" "));
    if (text) blocks.push({ kind: "paragraph", text });
    paragraph = [];
  };
  const flushTable = () => {
    if (table.length === 0) return;
    const { header, rows } = parseTableBlock(table);
    if (header.length > 0 || rows.length > 0) {
      blocks.push({
        kind: "table",
        header: header.map(cleanPacketText),
        rows: rows.map((row) => row.map(cleanPacketText)),
      });
    }
    table = [];
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (line.startsWith("|")) {
      flushParagraph();
      table.push(line);
      continue;
    }
    flushTable();
    if (!line) {
      flushParagraph();
      continue;
    }
    const hashHeading = line.match(/^#{1,4}\s+(.+)$/);
    if (hashHeading) {
      flushParagraph();
      blocks.push({ kind: "heading", text: cleanPacketText(hashHeading[1]) });
      continue;
    }
    // Numbered sections ("1. What this report was for") are headings.
    // Longer numbered sentences stay body text.
    const numberedHeading = line.match(/^\d+\.\s+(\S.*)$/);
    if (numberedHeading && line.length <= 120) {
      flushParagraph();
      blocks.push({ kind: "heading", text: cleanPacketText(line) });
      continue;
    }
    const bullet = rawLine.match(/^(\s*)[-*•]\s+(.+)$/) ?? rawLine.match(/^(\s*)\d+\)\s+(.+)$/);
    if (bullet && bullet[2].trim()) {
      flushParagraph();
      blocks.push({
        kind: "bullet",
        text: cleanPacketText(bullet[2]),
        depth: bullet[1].replace(/\t/g, "  ").length >= 2 ? 1 : 0,
      });
      continue;
    }
    paragraph.push(line);
  }
  flushParagraph();
  flushTable();
  return blocks;
}

export type PacketLab = {
  test: string;
  value: string;
  unit?: string | null;
  refMin?: number | null;
  refMax?: number | null;
  flag: string;
};

/** "13.2 g/dL" — never "13.2 /g/dL", never double spaces. */
export function formatPacketValue(lab: PacketLab): string {
  return cleanPacketText(`${lab.value}${lab.unit ? ` ${lab.unit}` : ""}`);
}

/** "13-17" with ASCII dash; a row with no printed range says so. */
export function formatPacketRange(lab: PacketLab): string {
  const min = lab.refMin ?? null;
  const max = lab.refMax ?? null;
  if (min === null && max === null) return NO_RANGE_COPY;
  return `${min === null ? "?" : min}-${max === null ? "?" : max}`;
}

export type PacketLabRow = {
  canonicalName?: string | null;
  test: string;
  value: number | string;
  unit?: string | null;
  ucumUnit?: string | null;
  loinc?: string | null;
  localCode?: string | null;
  refMin?: number | null;
  refMax?: number | null;
  flag: string;
  labMarkedCritical?: boolean | null;
  /** The report's date; enables the trends table and the source list. */
  date?: string | number | Date | null;
  sourceLab?: string | null;
  source?: string | null;
};

export type PacketReport = {
  createdAt: string | number | Date;
  /** The report's own printed/collected day, when known. Never the upload instant. */
  reportDay?: string | number | Date | null;
  summary: string;
  summaryDegraded?: boolean;
  /** C02: true when the summary predates the latest lab correction. */
  summaryStale?: boolean;
  labs?: PacketLabRow[] | null;
  /** Earlier results for the same analytes (from the lab history API). */
  history?: PacketLabRow[] | null;
  /** Optional patient-provided name for the cover page. */
  patientName?: string | null;
  /**
   * F03: the patient's own selected questions for this visit, in
   * order. When provided (even empty), they replace the fixed-only
   * list as the primary questions; the reviewed prompts follow.
   * Private notes/concerns are never passed here.
   */
  visitQuestions?: string[] | null;
  /** F03: confirmed medicines only (pending mentions never reach a packet). */
  medications?: Array<{ name: string; dose?: string | null; frequency?: string | null }> | null;
  /** Optional subtle watermark stamped on share-originated packets. */
  watermark?: string | null;
};

type RGB = [number, number, number];

export type PacketDoc = {
  setFont: (name: string, style?: string) => unknown;
  setFontSize: (size: number) => unknown;
  setTextColor: (r: number, g: number, b: number) => unknown;
  setDrawColor: (r: number, g: number, b: number) => unknown;
  setFillColor: (r: number, g: number, b: number) => unknown;
  setLineWidth: (w: number) => unknown;
  splitTextToSize: (text: string, maxWidth: number) => string[];
  text: (text: string, x: number, y: number) => unknown;
  line: (x1: number, y1: number, x2: number, y2: number) => unknown;
  rect: (x: number, y: number, w: number, h: number, style?: string) => unknown;
  addPage: () => unknown;
  /** Required so the disclaimer footer can be drawn on every page. */
  setPage: (page: number) => unknown;
  getNumberOfPages: () => number;
};

/**
 * `YYYY-MM-DD` calendar day for a stored value, or "" when unreadable.
 * Delegates to the shared R07 rule (strict real calendar days;
 * instants resolve in Asia/Kolkata) so the packet can never disagree
 * with web surfaces about which day a result belongs to.
 */
export function packetDay(value: string | number | Date | null | undefined): string {
  return calendarDay(value);
}

export type PacketTrend = { name: string; unit: string | null; points: PacketLabRow[] };

/**
 * The last `limit` dated results of each analyte, oldest first. Analytes with
 * fewer than two dated results are not a trend and are left out.
 */
export function recentTrends(rows: PacketLabRow[], limit = 3): PacketTrend[] {
  // R05: group by the shared series identity (name + unit + analyte
  // code/printed-test qualifier), never by name alone — fasting and
  // post-meal glucose must not collapse into one packet trend line
  // just because web charts keep them apart.
  const groups = new Map<string, { name: string; points: PacketLabRow[] }>();
  for (const row of rows) {
    if (!packetDay(row.date)) continue;
    const key = seriesKeyOf({
      canonicalName: row.canonicalName || row.test,
      test: row.test,
      unit: row.unit ?? null,
      ucumUnit: row.ucumUnit ?? null,
      loinc: row.loinc ?? null,
      localCode: row.localCode ?? null,
    });
    const group = groups.get(key);
    if (group) group.points.push(row);
    else groups.set(key, { name: row.canonicalName || row.test, points: [row] });
  }
  const trends: PacketTrend[] = [];
  for (const { name, points } of groups.values()) {
    const ordered = [...points].sort(
      (a, b) => Date.parse(String(a.date)) - Date.parse(String(b.date)),
    );
    const selected = ordered.slice(-limit);
    if (selected.length < 2) continue;
    trends.push({ name, unit: selected[selected.length - 1].unit ?? null, points: selected });
  }
  return trends.sort((a, b) => a.name.localeCompare(b.name));
}

export type PacketSource = { label: string; day: string };

/** Distinct source labs with the day they were seen, oldest first. */
export function packetSources(rows: PacketLabRow[]): PacketSource[] {
  const seen = new Map<string, PacketSource>();
  for (const row of rows) {
    const day = packetDay(row.date);
    if (!day) continue;
    const label = cleanPacketText(row.sourceLab || row.source || "Report");
    const key = `${label}::${day}`;
    if (!seen.has(key)) seen.set(key, { label, day });
  }
  return [...seen.values()].sort(
    (a, b) => a.day.localeCompare(b.day) || a.label.localeCompare(b.label),
  );
}

const PINE: RGB = [16, 44, 42];
const TEAL: RGB = [11, 118, 110];
const ROSE: RGB = [185, 28, 28];
const AMBER: RGB = [180, 83, 9];
const GRAY: RGB = [110, 110, 110];
const BLACK: RGB = [0, 0, 0];
const PAGE_BOTTOM = 770;

function drawTable(
  pdf: PacketDoc,
  y0: number,
  header: string[],
  rows: string[][],
  widths: number[],
  margin: number,
  flagColumn: number | null,
): number {
  let y = y0;
  const ensureSpace = (needed: number) => {
    if (y + needed > PAGE_BOTTOM) {
      pdf.addPage();
      y = 48;
    }
  };
  const drawRow = (
    cells: string[],
    opts: { header?: boolean; shade?: boolean; stripe?: boolean } = {},
  ) => {
    pdf.setFont("helvetica", opts.header ? "bold" : "normal");
    pdf.setFontSize(9);
    const wrapped = cells.map((cell, i) => pdf.splitTextToSize(cell, widths[i] - 10));
    const rowH = Math.max(...wrapped.map((w) => w.length), 1) * 12 + 8;
    ensureSpace(rowH);
    if (!opts.header && (opts.shade || opts.stripe)) {
      pdf.setFillColor(...(opts.shade ? ([220, 236, 231] as RGB) : ([247, 249, 248] as RGB)));
      pdf.rect(
        margin,
        y,
        widths.reduce((a, b) => a + b, 0),
        rowH,
        "F",
      );
    }
    let x = margin;
    cells.forEach((_, i) => {
      if (opts.header && opts.shade) {
        pdf.setFillColor(220, 236, 231);
        pdf.rect(x, y, widths[i], rowH, "F");
      }
      pdf.setDrawColor(200, 200, 200);
      pdf.setLineWidth(0.6);
      pdf.rect(x, y, widths[i], rowH);
      const isFlag = flagColumn === i && !opts.header;
      const flag = isFlag ? cells[i].toLowerCase() : "";
      const color: RGB = opts.header
        ? PINE
        : flag === "high"
          ? ROSE
          : flag === "low"
            ? AMBER
            : flag === "unknown"
              ? GRAY
              : BLACK;
      pdf.setTextColor(...color);
      wrapped[i].forEach((line, li) => pdf.text(line, x + 5, y + 12 + li * 12));
      x += widths[i];
    });
    y += rowH;
  };
  drawRow(header, { header: true, shade: true });
  let stripe = false;
  for (const row of rows) {
    const padded = [...row];
    while (padded.length < header.length) padded.push("");
    drawRow(padded.slice(0, header.length), { stripe });
    stripe = !stripe;
  }
  return y;
}

/**
 * Render the full doctor packet onto a jsPDF-compatible document.
 * Tables are drawn as real grids (never raw markdown), every string
 * passes through cleanPacketText, and every element reserves space
 * before drawing so nothing runs off the page.
 */
export function buildDoctorPacket(pdf: PacketDoc, report: PacketReport): void {
  const MARGIN = 46;
  const WIDTH = 595.28 - MARGIN * 2;
  let y = 54;

  const ensureSpace = (needed: number) => {
    if (y + needed > PAGE_BOTTOM) {
      pdf.addPage();
      y = 48;
    }
  };
  const paragraph = (
    text: string,
    x = MARGIN,
    size = 9.5,
    leading = 13.5,
    bold = false,
    color: RGB = BLACK,
  ) => {
    pdf.setFont("helvetica", bold ? "bold" : "normal");
    pdf.setFontSize(size);
    pdf.setTextColor(...color);
    for (const line of pdf.splitTextToSize(text, WIDTH - (x - MARGIN))) {
      ensureSpace(leading);
      pdf.text(line, x, y);
      y += leading;
    }
  };
  const sectionHeading = (text: string) => {
    y += 8;
    ensureSpace(34);
    pdf.setFont("helvetica", "bold");
    pdf.setFontSize(13);
    pdf.setTextColor(...PINE);
    pdf.text(text, MARGIN, y);
    y += 8;
    pdf.setDrawColor(...TEAL);
    pdf.setLineWidth(1.2);
    pdf.line(MARGIN, y, MARGIN + 44, y);
    y += 12;
  };

  // Scope (R04): trends, the source list and the cover period derive
  // from this packet's own rows plus any explicitly selected extra
  // rows in `history` — never from automatic account-wide history.
  // Callers pass history: [] for a report-only packet.
  const history = report.history ?? [];
  const allRows = [...(report.labs ?? []).filter((row) => packetDay(row.date)), ...history];
  const days = allRows
    .map((row) => packetDay(row.date))
    .filter(Boolean)
    .sort();
  const firstDay = days[0];
  const lastDay = days[days.length - 1];

  // Cover page: who it is for (optional), the period it covers, and what is
  // inside. The content pages start after it.
  pdf.setFont("helvetica", "bold");
  pdf.setFontSize(22);
  pdf.setTextColor(...PINE);
  pdf.text("MediClarity", MARGIN, 120);
  pdf.setFontSize(30);
  pdf.text("Doctor packet", MARGIN, 156);
  pdf.setFont("helvetica", "normal");
  pdf.setFontSize(11);
  pdf.setTextColor(...GRAY);
  pdf.text("A summary of your lab results to bring to a visit", MARGIN, 180);
  pdf.setDrawColor(...TEAL);
  pdf.setLineWidth(2);
  pdf.line(MARGIN, 194, MARGIN + WIDTH, 194);

  let coverY = 230;
  const coverLine = (text: string, size = 11, bold = false, color: RGB = BLACK) => {
    pdf.setFont("helvetica", bold ? "bold" : "normal");
    pdf.setFontSize(size);
    pdf.setTextColor(...color);
    for (const line of pdf.splitTextToSize(text, WIDTH)) {
      pdf.text(line, MARGIN, coverY);
      coverY += size + 6;
    }
  };
  if (report.patientName) {
    coverLine(`Prepared for: ${cleanPacketText(report.patientName)}`, 12, true, PINE);
  }
  coverLine(
    firstDay && lastDay
      ? firstDay === lastDay
        ? `Report date: ${firstDay}`
        : `Reports from ${firstDay} to ${lastDay}`
      : `Report date: ${packetDay(report.reportDay) || "unknown"}`,
  );
  coverLine(`Generated: ${packetDay(new Date())}`);
  coverY += 14;
  coverLine("What is inside", 13, true, PINE);
  for (const item of [
    "Values that need prompt clinical attention, when any",
    "A findings table with the range each report printed",
    "Trends at a glance for repeated analytes",
    "A plain-language summary and questions to ask",
    "The source reports this packet was built from",
  ]) {
    coverLine(`-  ${item}`, 10);
  }
  pdf.setFont("helvetica", "normal");
  pdf.setFontSize(9);
  pdf.setTextColor(120, 120, 120);
  let coverDisclaimerY = 730;
  for (const line of pdf.splitTextToSize(aiDisclaimer("packet"), WIDTH)) {
    pdf.text(line, MARGIN, coverDisclaimerY);
    coverDisclaimerY += 12;
  }
  pdf.addPage();
  y = 48;

  sectionHeading("Abnormal structured results");
  const labs = report.labs ?? [];

  // P4: a value outside a critical limit must carry conservative escalation copy
  // in the packet too. A doctor reading a printed packet has no browser and no
  // banner, so the deterministic classifier's directive is written into the
  // document itself. Rows whose unit could not be read are included as a
  // check-this-row note rather than silently dropped.
  const escalationRows: Array<{ lab: PacketLabRow; directive: string; level: CriticalLevel }> = [];
  for (const lab of labs) {
    const numeric = toFiniteNumber(lab.value);
    if (numeric === null) continue;
    const decision = criticalValueDecision(
      lab.canonicalName || lab.test,
      numeric,
      lab.unit ?? null,
      { labMarkedCritical: lab.labMarkedCritical === true },
    );
    if (decision.level !== "none" && decision.directive) {
      escalationRows.push({ lab, directive: decision.directive, level: decision.level });
    }
  }
  if (escalationRows.length > 0) {
    sectionHeading("Values that need prompt clinical attention");
    for (const { lab, directive, level } of escalationRows) {
      const marker =
        level === "unit-unreadable"
          ? " (unit could not be read)"
          : level === "specimen-advisory"
            ? " (not compared: non-blood specimen, value flagged for review)"
            : level === "critical-marked"
              ? " (marked critical by the lab)"
              : "";
      paragraph(
        `-  ${cleanPacketText(lab.canonicalName || lab.test)}: ${formatPacketValue({
          test: "",
          value: String(lab.value),
          unit: lab.unit ?? null,
          flag: lab.flag,
        })}${marker} - ${cleanPacketText(directive)}`,
        MARGIN + 6,
      );
    }
  }

  const abnormal = labs.filter((lab) => lab.flag === "high" || lab.flag === "low");
  if (abnormal.length === 0) {
    paragraph("No abnormal structured rows available.");
  } else {
    for (const lab of abnormal) {
      paragraph(
        `-  ${cleanPacketText(lab.canonicalName || lab.test)}: ${formatPacketValue({ test: "", value: String(lab.value), unit: lab.unit ?? null, flag: lab.flag })} (${lab.flag})`,
        MARGIN + 6,
      );
    }
  }

  sectionHeading("Findings table");
  if (labs.length === 0) {
    paragraph("No structured lab rows were extracted from this report.");
  } else {
    const widths = [196, 96, 112, WIDTH - 196 - 96 - 112];
    y = drawTable(
      pdf,
      y,
      ["Test", "Result", "Reference", "Status"],
      labs.map((lab) => [
        cleanPacketText(lab.canonicalName || lab.test),
        formatPacketValue({
          test: "",
          value: String(lab.value),
          unit: lab.unit ?? null,
          flag: lab.flag,
        }),
        formatPacketRange({
          test: "",
          value: "",
          refMin: lab.refMin ?? null,
          refMax: lab.refMax ?? null,
          flag: lab.flag,
        }),
        lab.flag,
      ]),
      widths,
      MARGIN,
      3,
    );
  }

  sectionHeading("Plain-language summary");
  if (report.summaryDegraded) {
    paragraph(
      "Note: this summary was generated automatically from the results because the summary service was unavailable.",
      MARGIN,
    );
  }
  if (report.summaryStale) {
    paragraph(
      "Note: this summary was written before the latest correction. The tables in this packet show current values.",
      MARGIN,
    );
  }
  const hasStructuredLabs = labs.length > 0;
  for (const block of splitSummaryBlocks(report.summary)) {
    if (block.kind === "heading") {
      y += 4;
      ensureSpace(28);
      pdf.setFont("helvetica", "bold");
      pdf.setFontSize(11);
      pdf.setTextColor(...PINE);
      for (const line of pdf.splitTextToSize(block.text, WIDTH)) {
        ensureSpace(15);
        pdf.text(line, MARGIN, y);
        y += 15;
      }
    } else if (block.kind === "bullet") {
      paragraph(`-  ${block.text}`, MARGIN + block.depth * 14);
    } else if (block.kind === "paragraph") {
      paragraph(block.text);
      y += 3;
    } else if (!hasStructuredLabs && (block.header.length > 0 || block.rows.length > 0)) {
      // Summary-embedded table, only when no structured rows exist (avoids duplication).
      const count = Math.max(block.header.length, 1);
      const widths = block.header.map(() => WIDTH / count);
      const paddedRows = block.rows.map((row) => {
        const padded = [...row];
        while (padded.length < block.header.length) padded.push("");
        return padded.slice(0, block.header.length);
      });
      y = drawTable(pdf, y, block.header, paddedRows, widths, MARGIN, null);
    }
  }

  sectionHeading("Trends at a glance");
  const trends = recentTrends(allRows);
  if (trends.length === 0) {
    paragraph("Not enough dated results yet for a trend.");
  } else {
    paragraph(
      "The last results for each analyte, oldest first, with the range printed on each report.",
      MARGIN,
      8.5,
    );
    const nameWidth = 150;
    const chartWidth = 96;
    const valueWidth = WIDTH - nameWidth - chartWidth - 12;
    for (const trend of trends) {
      const values = trend.points
        .map((point) => {
          const range =
            point.refMin != null || point.refMax != null
              ? ` (${formatPacketRange({
                  test: "",
                  value: "",
                  refMin: point.refMin ?? null,
                  refMax: point.refMax ?? null,
                  flag: point.flag,
                })})`
              : "";
          return `${packetDay(point.date)}: ${formatPacketValue({
            test: "",
            value: String(point.value),
            unit: point.unit ?? null,
            flag: point.flag,
          })}${range}`;
        })
        .join("\n");
      const lines = pdf.splitTextToSize(values, valueWidth);
      const rowHeight = Math.max(lines.length * 11, 26);
      ensureSpace(rowHeight + 12);

      pdf.setFont("helvetica", "bold");
      pdf.setFontSize(9);
      pdf.setTextColor(...PINE);
      pdf.text(cleanPacketText(trend.name), MARGIN, y + 9);
      pdf.setFont("helvetica", "normal");
      pdf.setTextColor(...BLACK);
      lines.forEach((line, index) => pdf.text(line, MARGIN + nameWidth, y + 9 + index * 11));

      // A sparkline only when every point shares one unit; mixing units in one
      // line would imply a comparison that does not exist.
      const units = new Set(trend.points.map((point) => (point.unit ?? "").toLowerCase()));
      const numeric = trend.points
        .map((point) => toFiniteNumber(point.value))
        .filter((value): value is number => value !== null);
      if (units.size === 1 && numeric.length >= 2) {
        const min = Math.min(...numeric);
        const max = Math.max(...numeric);
        const span = max - min || 1;
        const chartX = MARGIN + WIDTH - chartWidth;
        const chartY = y + 6;
        const chartHeight = 22;
        pdf.setDrawColor(...TEAL);
        pdf.setLineWidth(1.2);
        for (let i = 1; i < numeric.length; i += 1) {
          pdf.line(
            chartX + ((i - 1) * chartWidth) / (numeric.length - 1),
            chartY + chartHeight - ((numeric[i - 1] - min) / span) * chartHeight,
            chartX + (i * chartWidth) / (numeric.length - 1),
            chartY + chartHeight - ((numeric[i] - min) / span) * chartHeight,
          );
        }
      }

      y += rowHeight + 6;
      pdf.setDrawColor(220, 220, 220);
      pdf.setLineWidth(0.5);
      pdf.line(MARGIN, y, MARGIN + WIDTH, y);
      y += 8;
    }
  }

  const sources = packetSources(allRows);
  if (sources.length > 0) {
    sectionHeading("Source reports");
    for (const source of sources) {
      paragraph(`-  ${source.label} (${source.day})`, MARGIN + 6);
    }
  }

  const selectedQuestions = (report.visitQuestions ?? [])
    .map((q) => cleanPacketText(q))
    .filter(Boolean);
  const medications = (report.medications ?? []).filter((m) => cleanPacketText(m.name));
  if (medications.length > 0) {
    sectionHeading("Confirmed medicines");
    paragraph(
      "Medicines confirmed by the patient. Doses are as recorded; confirm before acting.",
      MARGIN,
      8.5,
    );
    for (const med of medications) {
      const parts = [cleanPacketText(med.name)];
      if (cleanPacketText(med.dose)) parts.push(cleanPacketText(med.dose));
      if (cleanPacketText(med.frequency)) parts.push(cleanPacketText(med.frequency));
      paragraph(`-  ${parts.join(", ")}`, MARGIN + 6);
    }
  }

  sectionHeading("Questions to ask");
  const reviewedPrompts = [
    "Which results need follow-up?",
    "Should any test be repeated, and when?",
    "Do medicines or recent illness affect these results?",
  ];
  if (Array.isArray(report.visitQuestions)) {
    // F03: the patient's selected questions lead; reviewed prompts
    // remain available below them, never instead of them.
    if (selectedQuestions.length === 0) {
      paragraph("No personal questions were selected for this visit.");
    } else {
      for (const question of selectedQuestions) {
        paragraph(`-  ${question}`, MARGIN + 6);
      }
    }
    paragraph("Reviewed prompts:", MARGIN, 9, 13.5, true);
    for (const question of reviewedPrompts) {
      paragraph(`-  ${question}`, MARGIN + 6);
    }
  } else {
    for (const question of reviewedPrompts) {
      paragraph(`-  ${question}`, MARGIN + 6);
    }
  }
  y += 12;
  ensureSpace(24);
  pdf.setFont("helvetica", "normal");
  pdf.setFontSize(9);
  pdf.setTextColor(120, 120, 120);
  for (const line of pdf.splitTextToSize(aiDisclaimer("packet"), WIDTH)) {
    ensureSpace(13);
    pdf.text(line, MARGIN, y);
    y += 13;
  }

  // Every page carries the information-only line, not just the last one: a
  // printed packet is read page by page, out of order.
  const watermark = cleanPacketText(report.watermark).slice(0, 80);
  const pages = pdf.getNumberOfPages();
  for (let page = 1; page <= pages; page += 1) {
    pdf.setPage(page);
    if (watermark) {
      pdf.setFont("helvetica", "normal");
      pdf.setFontSize(8);
      pdf.setTextColor(140, 140, 140);
      pdf.text(watermark, MARGIN, 28);
    }
    pdf.setFont("helvetica", "normal");
    pdf.setFontSize(8);
    pdf.setTextColor(120, 120, 120);
    pdf.text("MediClarity - information only, not medical advice", MARGIN, 812);
    pdf.text(`Page ${page} of ${pages}`, 595.28 - MARGIN - 50, 812);
  }
}
