/**
 * A01 anatomy evidence selection (Stage 5, plan §8): resolve the
 * exact statement/page/subject/date/polarity/side/region behind an
 * anatomy suggestion before anything is highlighted.
 *
 * Conservative by construction (ADR-0048 lineage):
 * - Negated evidence never selects a sub-region.
 * - Past evidence selects at most the organ overview.
 * - Family-history evidence is text-only (it is not the patient's
 *   own finding).
 * - Conflicting sides or multiple sub-regions degrade to organ
 *   overview; unsupported/ambiguous signals degrade to text.
 * - Manual exploration is never a report finding (source "manual"
 *   always resolves to overview).
 * - No evidence (e.g. after source deletion) restores overview.
 * Extraction is deterministic phrase matching over the report
 * text — never model inference, never anatomy from a lab value alone.
 */
import { ORGAN_IDS, type OrganId } from "./types.ts";
import { partsFor, partKey } from "./parts.ts";

export type EvidencePolarity = "affirmed" | "negated";
export type EvidenceTimeContext = "current" | "past" | "unknown";
export type EvidenceSide = "left" | "right" | "bilateral" | "unknown";
export type EvidenceSource = "report-evidence" | "manual";

export type EvidenceItem = {
  /** Exact sentence/span this item was resolved from. */
  statement: string;
  page: number | null;
  subjectProfileId: string | null;
  date: string | null;
  polarity: EvidencePolarity;
  timeContext: EvidenceTimeContext;
  familyHistory: boolean;
  side: EvidenceSide;
  organId: OrganId | null;
  subRegion: string | null;
  source: EvidenceSource;
};

const NEGATION_CUES = /\b(no|not|without|negative for|denies|absent|unremarkable|never)\b/i;
const PAST_CUES =
  /\b(previous|prior|previously|history of|earlier|in the past|years ago|last year)\b/i;
const FAMILY_CUES =
  /\bfamily history\b|\b(mother|father|sister|brother|parent)\b[^.!?]{0,40}\b(history|had|has|diagnosed|with)\b/i;

const ORGAN_KEYWORDS: Array<{ organId: OrganId; pattern: RegExp }> = [
  { organId: "right-kidney", pattern: /\bright kidney\b/i },
  { organId: "heart", pattern: /\bheart\b|\bcardiac\b/i },
  { organId: "lung", pattern: /\blungs?\b|\bpulmonary\b/i },
  { organId: "kidney", pattern: /\bkidneys?\b|\brenal\b/i },
  { organId: "liver", pattern: /\bliver\b|\bhepatic\b/i },
  { organId: "stomach", pattern: /\bstomach\b|\bgastric\b/i },
  { organId: "intestine", pattern: /\bintestines?\b|\bbowel\b|\bcolon\b/i },
  { organId: "pancreas", pattern: /\bpancreas\b|\bpancreatic\b/i },
  { organId: "brain", pattern: /\bbrain\b|\bcerebral\b/i },
  { organId: "thyroid", pattern: /\bthyroid\b/i },
  { organId: "nose-sinus", pattern: /\bsinus(es)?\b|\bnasal\b/i },
  { organId: "bladder", pattern: /\bbladder\b/i },
  { organId: "spleen", pattern: /\bspleen\b|\bsplenic\b/i },
];

function detectSide(text: string): EvidenceSide {
  const hasLeft = /\bleft\b/i.test(text);
  const hasRight = /\bright\b/i.test(text);
  if (hasLeft && hasRight) return "bilateral";
  if (/\bbilateral\b|\bboth sides\b/i.test(text)) return "bilateral";
  if (hasLeft) return "left";
  if (hasRight) return "right";
  return "unknown";
}

function matchOrganAndPart(sentence: string): {
  organId: OrganId | null;
  subRegion: string | null;
} {
  for (const organId of ORGAN_IDS) {
    for (const part of partsFor(organId)) {
      if (part.phrase && part.phrase.test(sentence)) {
        return { organId, subRegion: partKey(part) };
      }
    }
  }
  for (const { organId, pattern } of ORGAN_KEYWORDS) {
    if (pattern.test(sentence)) return { organId, subRegion: null };
  }
  return { organId: null, subRegion: null };
}

/** Split report text into sentence-like evidence spans (bounded). */
export function splitEvidenceSentences(text: string): string[] {
  if (!text) return [];
  return text
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 200)
    .map((s) => (s.length > 500 ? s.slice(0, 500) : s));
}

/** Classify one sentence/span into an evidence item (deterministic cues only). */
export function classifyEvidenceSentence(
  sentence: string,
  context: {
    page?: number | null;
    subjectProfileId?: string | null;
    date?: string | null;
    source?: EvidenceSource;
  } = {},
): EvidenceItem {
  const { organId, subRegion } = matchOrganAndPart(sentence);
  return {
    statement: sentence,
    page: context.page ?? null,
    subjectProfileId: context.subjectProfileId ?? null,
    date: context.date ?? null,
    polarity: NEGATION_CUES.test(sentence) ? "negated" : "affirmed",
    timeContext: PAST_CUES.test(sentence) ? "past" : "current",
    familyHistory: FAMILY_CUES.test(sentence),
    side: detectSide(sentence),
    organId,
    subRegion,
    source: context.source ?? "report-evidence",
  };
}

export function extractEvidenceItems(
  text: string,
  context: {
    page?: number | null;
    subjectProfileId?: string | null;
    date?: string | null;
  } = {},
): EvidenceItem[] {
  return splitEvidenceSentences(text).map((sentence) =>
    classifyEvidenceSentence(sentence, context),
  );
}

export type EvidenceSelectionMode = "subregion" | "organ" | "overview" | "text";

export type EvidenceSelection = {
  mode: EvidenceSelectionMode;
  organId: OrganId | null;
  subRegion: string | null;
  side: EvidenceSide;
  reasons: string[];
};

/**
 * Resolve what may be shown for one organ from its evidence items.
 * Manual-source items never count as findings. Family-history and
 * negated-only evidence degrade to text; past-only to organ level;
 * side conflicts and multiple sub-regions degrade to organ level
 * with side unknown.
 */
export function resolveEvidenceSelection(
  organId: OrganId,
  items: EvidenceItem[],
): EvidenceSelection {
  // Kidney evidence pools across the generic/right-kidney pair for
  // side-conflict detection (the taxonomy splits them; a left+right
  // conflict must still degrade), while sub-regions only ever
  // resolve from parts belonging to the requested organ.
  const pooledOrgans: OrganId[] =
    organId === "kidney" || organId === "right-kidney" ? ["kidney", "right-kidney"] : [organId];
  const own = items.filter(
    (item) =>
      item.organId !== null &&
      pooledOrgans.includes(item.organId) &&
      item.source === "report-evidence",
  );
  if (own.length === 0) {
    return {
      mode: "overview",
      organId,
      subRegion: null,
      side: "unknown",
      reasons: ["no-evidence"],
    };
  }
  const ownNonFamily = own.filter((item) => !item.familyHistory);
  if (ownNonFamily.length === 0) {
    return {
      mode: "text",
      organId,
      subRegion: null,
      side: "unknown",
      reasons: ["family-history-only"],
    };
  }
  const affirmedCurrent = ownNonFamily.filter(
    (item) => item.polarity === "affirmed" && item.timeContext === "current",
  );
  if (affirmedCurrent.length === 0) {
    const hasPast = ownNonFamily.some(
      (item) => item.polarity === "affirmed" && item.timeContext === "past",
    );
    return hasPast
      ? {
          mode: "organ",
          organId,
          subRegion: null,
          side: "unknown",
          reasons: ["past-evidence-only"],
        }
      : {
          mode: "text",
          organId,
          subRegion: null,
          side: "unknown",
          reasons: ["negated-or-unsupported"],
        };
  }

  const ownPartKeys = new Set(partsFor(organId).map((p) => partKey(p)));
  const subRegions = [
    ...new Set(
      affirmedCurrent
        .map((i) => i.subRegion)
        .filter((s): s is string => Boolean(s) && ownPartKeys.has(s as string)),
    ),
  ];
  // Kidney pair: evidence may uniquely own a sibling organ's part
  // (e.g. a generic "kidney" suggestion with right-kidney cortex
  // evidence). Exactly one such candidate refines the organ.
  const siblingCandidates = [
    ...new Set(
      affirmedCurrent
        .filter((i) => i.organId !== null && i.organId !== organId && i.subRegion)
        .map((i) => `${i.organId}::${i.subRegion}`),
    ),
  ];
  const sides = [...new Set(affirmedCurrent.map((i) => i.side).filter((s) => s !== "unknown"))];
  const hasSideConflict = sides.includes("left") && sides.includes("right");
  if (subRegions.length > 1) {
    return {
      mode: "organ",
      organId,
      subRegion: null,
      side: "unknown",
      reasons: ["multiple-subregions"],
    };
  }
  if (hasSideConflict) {
    return {
      mode: "organ",
      organId,
      subRegion: null,
      side: "unknown",
      reasons: ["side-conflict"],
    };
  }
  const side = sides.length === 1 ? sides[0] : "unknown";
  if (subRegions.length === 1) {
    return {
      mode: "subregion",
      organId,
      subRegion: subRegions[0],
      side,
      reasons: ["affirmed-current"],
    };
  }
  if (subRegions.length === 0 && siblingCandidates.length === 1) {
    const [siblingOrgan, siblingSubRegion] = siblingCandidates[0].split("::") as [OrganId, string];
    return {
      mode: "subregion",
      organId: siblingOrgan,
      subRegion: siblingSubRegion,
      side,
      reasons: ["affirmed-current"],
    };
  }
  return { mode: "organ", organId, subRegion: null, side, reasons: ["affirmed-current"] };
}
