// P6: typed record tools for the record chat.
//
// MedGemma 2's headline capability is native medical tool calling. MediClarity
// keeps the *deciding* deterministic (see ADR-0014): the question selects a
// small, typed tool set, the server runs each tool over data it already
// scoped to this user, and only the formatted result enters the prompt. The
// model never chooses a tool and never sees more of the record than the
// selected tools need.
//
// Pure and testable: selection from the question, formatting from supplied
// data. No ids, no values beyond the user's own rows, no interpretation.

import { rankDocuments, type SearchDocument } from "./local-retrieval.ts";
import { namedAnalyteTermsForQuestion } from "./record-retrieval.ts";

export type RecordToolId =
  | "latest_value"
  | "compare_last_two"
  | "count_reports"
  | "next_appointment"
  | "active_medications"
  | "search_record";

export type ToolCall = { id: RecordToolId; analyte?: string; query?: string };

export type ToolLab = {
  canonicalName: string;
  value: number;
  unit?: string | null;
  ucumUnit?: string | null;
  refMin?: number | null;
  refMax?: number | null;
  date: string;
};

export type ToolData = {
  labs: ToolLab[];
  reportCount: number;
  nextAppointment?: { date: string; time?: string | null; providerId?: string | null } | null;
  medications: Array<{ name: string; dose?: string | null; frequency?: string | null }>;
  /** Canonical analyte names the user's record knows about. */
  knownAnalytes?: string[];
  /** The user's own documents for local retrieval (search_record). */
  searchDocuments?: SearchDocument[];
};

export type ToolResult = { title: string; lines: string[] };

const MAX_LINES = 4;
const MAX_CHARS = 160;

function clip(value: string, max = MAX_CHARS): string {
  const clean = value.replace(/\s+/g, " ").trim();
  return clean.length <= max ? clean : `${clean.slice(0, max - 1)}…`;
}

function formatValue(value: number, unit?: string | null): string {
  const number = String(Number(value.toFixed(2)));
  if (!unit) return number;
  return unit === "%" ? `${number}%` : `${number} ${unit}`;
}

function formatRange(min?: number | null, max?: number | null): string {
  if (min == null && max == null) return "";
  if (min == null) return ` (range printed: up to ${max})`;
  if (max == null) return ` (range printed: ${min} or more)`;
  return ` (range printed: ${min}-${max})`;
}

/**
 * The analyte a question names, if any (longest match wins).
 *
 * Two matchers compete by span in the question: the longest exact
 * record-name match (word-boundary aligned, so a stored non-curated
 * analyte containing a curated alias — "Thyroglobulin" ⊃ "Globulin" —
 * keeps its own identity, and "LDL" inside "VLDL" never matches), and
 * curated display-alias resolution via retrieval's helper (bare "LDL"
 * or "LDL-C" → canonical "LDL Cholesterol"; "hemoglobin A1c" beats
 * "hemoglobin" because its alias span is longer). The resolved
 * canonical is matched back onto the caller's known set, so a name
 * this record does not carry is still no match. No analyte code is
 * ever invented here.
 */
export function mentionedAnalyte(question: string, known: string[]): string | undefined {
  const text = question.toLowerCase();
  // Exact record-name match (word-boundary aligned, longest first): a
  // stored non-curated analyte that merely CONTAINS a curated alias
  // ("Thyroglobulin" ⊃ "Globulin") must keep its own identity, and a
  // name inside another word ("LDL" inside "VLDL") must not match.
  const boundary = (name: string) =>
    name.length >= 2 &&
    new RegExp(
      `(?<![a-z0-9])${name.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![a-z0-9])`,
    ).test(text);
  const exact = [...known].sort((a, b) => b.length - a.length).find(boundary);
  const named = namedAnalyteTermsForQuestion(question);
  const curatedKnown = named
    ? known.find((name) => name.toLowerCase() === named.canonicalName.toLowerCase())
    : undefined;
  if (exact && curatedKnown && exact.toLowerCase() !== curatedKnown.toLowerCase()) {
    // More specific mention in the question wins: compare the exact name's
    // span against the longest curated alias actually present ("hemoglobin
    // a1c" beats exact "Hemoglobin"; "globulin" loses to "Thyroglobulin").
    const curatedSpan = Math.max(
      0,
      ...[...named!.terms].filter((t) => text.includes(t.toLowerCase())).map((t) => t.length),
    );
    return curatedSpan > exact.length ? curatedKnown : exact;
  }
  return exact ?? curatedKnown;
}

const BARE_ASK_FILLER = new Set([
  "my",
  "what",
  "s",
  "is",
  "was",
  "current",
  "latest",
  "last",
  "most",
  "recent",
  "value",
  "values",
  "level",
  "levels",
  "result",
  "results",
  "reading",
  "readings",
  "please",
  "the",
  "tell",
  "me",
  "about",
  "show",
  "give",
  "get",
]);

/**
 * A question that is only the analyte mention (plus filler: "LDL",
 * "my LDL value?") is a direct latest-value ask, even with no latest
 * trigger word. Anything with other content words ("explain LDL",
 * "when was my LDL high") is not bare and keeps its previous routing.
 */
function isBareAnalyteAsk(question: string, analyte: string): boolean {
  const tokens = question
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
    .filter((token) => !BARE_ASK_FILLER.has(token));
  if (tokens.length === 1) return true;
  const canonicalTokens = analyte
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
    .join(" ");
  return tokens.join(" ") === canonicalTokens;
}

/**
 * At most two tools per turn. Emergency and condition questions select none:
 * the caller routes those away before any tool could run.
 */
export function selectTools(question: string, knownAnalytes: string[] = []): ToolCall[] {
  const text = question.toLowerCase().replace(/[’]/g, "'");
  if (
    /\b(chest pain|can'?t breathe|suicid|kill myself|severe bleeding|stroke|overdose|emergency)\b/.test(
      text,
    )
  ) {
    return [];
  }

  // Record-admin questions first: "how many reports do I have" contains
  // "do I have" but asks about the record, not a condition.
  const admin: ToolCall[] = [];
  if (/\bhow many reports|number of reports|reports (?:do i have|on file)\b/.test(text)) {
    admin.push({ id: "count_reports" });
  }
  if (/\bnext appointment|when is my appointment|upcoming appointment\b/.test(text)) {
    admin.push({ id: "next_appointment" });
  }
  if (/\bmedications?\b/.test(text) && /\b(taking|active|current|on)\b/.test(text)) {
    admin.push({ id: "active_medications" });
  }
  if (admin.length > 0) return admin.slice(0, 2);

  if (/\b(do i have|could it be|is it cancer|diagnos)\b/.test(text)) return [];

  const calls: ToolCall[] = [];
  const analyte = mentionedAnalyte(question, knownAnalytes);
  const compare =
    /\b(chang(?:e|ed)|compare|difference|delta|since (?:my )?last|trend|went (?:up|down)|higher|lower)\b/.test(
      text,
    );
  // "what's my …" (and the apostrophe-less "whats my") is the same direct
  // ask as "what is my …"; a bare analyte mention ("LDL") asks for its
  // latest value too. Mirrors the direct-named-value routing in
  // record-chat.ts, which retrieval already aligned with.
  const latest =
    /\b(latest|last|most recent|current|what(?:'s| is| was) my|whats my)\b/.test(text) ||
    (analyte ? isBareAnalyteAsk(question, analyte) : false);

  if (analyte && compare) calls.push({ id: "compare_last_two", analyte });
  else if (analyte && latest) calls.push({ id: "latest_value", analyte });

  // Local retrieval over the user's own documents, for questions that ask
  // where something appeared rather than for the newest value.
  if (/\b(when was|which report|find|search|ever|history of|any report)\b/.test(text)) {
    calls.push({ id: "search_record", query: question });
  }

  return calls.slice(0, 2);
}

const byDateDesc = (a: ToolLab, b: ToolLab) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0);

/** Run one tool over the user's own data. Null when there is nothing to say. */
export function runTool(call: ToolCall, data: ToolData): ToolResult | null {
  if (call.id === "count_reports") {
    return {
      title: "Reports on file",
      lines: [`You have ${data.reportCount} report${data.reportCount === 1 ? "" : "s"} on file.`],
    };
  }

  if (call.id === "next_appointment") {
    const next = data.nextAppointment;
    if (!next) return null;
    const when = [next.date, next.time].filter(Boolean).join(" ");
    return {
      title: "Next appointment",
      lines: [clip(`${when}${next.providerId ? ` with ${next.providerId}` : ""}.`)],
    };
  }

  if (call.id === "active_medications") {
    if (data.medications.length === 0) return null;
    return {
      title: "Active medications",
      lines: data.medications
        .slice(0, MAX_LINES)
        .map((medication) =>
          clip(
            [medication.name, medication.dose, medication.frequency].filter(Boolean).join(" · "),
          ),
        ),
    };
  }

  if (call.id === "search_record") {
    const hits = rankDocuments(call.query ?? "", data.searchDocuments ?? [], { limit: 3 });
    if (hits.length === 0) return null;
    return {
      title: "Matching reports",
      lines: hits.map((hit) => clip([hit.label, hit.date].filter(Boolean).join(" · ") || hit.id)),
    };
  }

  const analyte = call.analyte;
  if (!analyte) return null;
  const rows = data.labs
    .filter((lab) => lab.canonicalName.toLowerCase() === analyte.toLowerCase())
    .sort(byDateDesc)
    .slice(0, 2);
  if (rows.length === 0) return null;

  const [latest, previous] = rows;
  if (call.id === "latest_value") {
    return {
      title: `Latest ${latest.canonicalName}`,
      lines: [
        clip(
          `${formatValue(latest.value, latest.ucumUnit ?? latest.unit)} on ${latest.date.slice(0, 10)}${formatRange(latest.refMin, latest.refMax)}.`,
        ),
      ],
    };
  }

  if (!previous) return null;
  const change = latest.value - previous.value;
  const direction = change > 0 ? "higher" : change < 0 ? "lower" : "unchanged";
  const unit = latest.ucumUnit ?? latest.unit ?? null;
  const detail =
    change === 0 ? "no change" : `${change > 0 ? "+" : "−"}${Math.abs(Number(change.toFixed(2)))}`;
  const rangeStatus =
    latest.refMin == null && latest.refMax == null
      ? "your lab printed no range for the latest result"
      : (latest.refMin != null && latest.value < latest.refMin) ||
          (latest.refMax != null && latest.value > latest.refMax)
        ? "the latest result is outside the range printed by your lab"
        : "the latest result is within the range printed by your lab";
  return {
    title: `${latest.canonicalName} since last test`,
    lines: [
      clip(
        `${formatValue(previous.value, unit)} -> ${formatValue(latest.value, unit)} (${detail}), ${direction} than last time.`,
      ),
      clip(`${rangeStatus.charAt(0).toUpperCase()}${rangeStatus.slice(1)}.`),
    ],
  };
}
