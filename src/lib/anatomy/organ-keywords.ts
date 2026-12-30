import { partsFor, partKey, type AnatomyPart } from "./parts.ts";
import {
  MAX_VISUALIZATIONS_PER_REPORT,
  MIN_VISUALIZATION_CONFIDENCE,
  ORGAN_IDS,
  type OrganId,
  type VisualizationSuggestion,
} from "./types.ts";

export type LabSignal = {
  /** Canonical lab name, e.g. "Hemoglobin" (matches labs.ts canonicalName). */
  canonicalName?: string;
  /** Raw printed test name as fallback. */
  test?: string;
  /** Numeric result; scoring ignores numerics, kept for caller convenience. */
  value?: number;
  flag?: "normal" | "high" | "low" | "unknown";
};

/**
 * Deterministic lab -> organ map. Labs are weighted higher than free text
 * because a printed measurement is stronger evidence than a stray word.
 * Canonical names mirror src/lib/labs.ts so extraction output plugs in
 * directly; matching is case-insensitive and substring-based.
 */
const LAB_TO_ORGAN: ReadonlyArray<{ match: string; organId: OrganId; weight: number }> = [
  // Kidney
  { match: "creatinine", organId: "kidney", weight: 3 },
  { match: "egfr", organId: "kidney", weight: 3 },
  { match: "e gfr", organId: "kidney", weight: 3 },
  { match: "urea", organId: "kidney", weight: 2 },
  { match: "bun", organId: "kidney", weight: 2 },
  // Liver
  { match: "alt", organId: "liver", weight: 3 },
  { match: "sgpt", organId: "liver", weight: 3 },
  { match: "ast", organId: "liver", weight: 3 },
  { match: "sgot", organId: "liver", weight: 3 },
  { match: "alp", organId: "liver", weight: 2 },
  { match: "alkaline phosphatase", organId: "liver", weight: 2 },
  { match: "ggt", organId: "liver", weight: 3 },
  { match: "bilirubin", organId: "liver", weight: 3 },
  // Thyroid
  { match: "tsh", organId: "thyroid", weight: 3 },
  { match: "thyroid", organId: "thyroid", weight: 3 },
  { match: "t3", organId: "thyroid", weight: 2 },
  { match: "t4", organId: "thyroid", weight: 2 },
  { match: "ft3", organId: "thyroid", weight: 2 },
  { match: "ft4", organId: "thyroid", weight: 2 },
  // Heart / circulation
  { match: "ldl", organId: "heart", weight: 3 },
  { match: "hdl", organId: "heart", weight: 2 },
  { match: "cholesterol", organId: "heart", weight: 2 },
  { match: "triglyceride", organId: "heart", weight: 2 },
  { match: "troponin", organId: "heart", weight: 3 },
  { match: "ck-mb", organId: "heart", weight: 3 },
  { match: "bnp", organId: "heart", weight: 3 },
  { match: "nt-probnp", organId: "heart", weight: 3 },
  // Pancreas / glucose
  { match: "glucose", organId: "pancreas", weight: 3 },
  { match: "blood sugar", organId: "pancreas", weight: 3 },
  { match: "hba1c", organId: "pancreas", weight: 3 },
  { match: "glycated hemoglobin", organId: "pancreas", weight: 3 },
  { match: "amylase", organId: "pancreas", weight: 3 },
  { match: "lipase", organId: "pancreas", weight: 3 },
  { match: "insulin", organId: "pancreas", weight: 2 },
  { match: "c-peptide", organId: "pancreas", weight: 2 },
  // Lung (systemic inflammation markers like CRP/ESR are
  // deliberately unmapped: too nonspecific to illustrate an organ alone)
  { match: "abg", organId: "lung", weight: 2 },
  // Nonspecific blood counts and vitamin levels do not select one organ.
];

/**
 * Free-text symptom/condition phrases -> organ. Lower weight than labs.
 * Word-boundary matched to avoid substrings (e.g. "heart" in "hearth").
 */
const thyroidTerm =
  /(?<!\bpara[\s‐‑–-]{1,5})\bthyroid\b(?![ -]+(?:cartilage|artery|vein|notch)\b)/i;
const KEYWORD_TO_ORGAN: ReadonlyArray<{
  pattern: RegExp;
  organId: OrganId;
  weight: number;
  relatedTo: string;
}> = [
  // Stomach
  {
    pattern: /\bgastritis\b/i,
    organId: "stomach",
    weight: 3,
    relatedTo: "stomach-lining health",
  },
  {
    pattern: /\bstomach\b/i,
    organId: "stomach",
    weight: 2,
    relatedTo: "stomach health",
  },
  {
    pattern: /\bgastric\b/i,
    organId: "stomach",
    weight: 2,
    relatedTo: "stomach health",
  },
  {
    pattern: /h\.?\s?pylori/i,
    organId: "stomach",
    weight: 3,
    relatedTo: "stomach health",
  },
  {
    pattern: /\bacidity\b/i,
    organId: "stomach",
    weight: 2,
    relatedTo: "acidity",
  },
  {
    pattern: /\bgerd\b/i,
    organId: "stomach",
    weight: 2,
    relatedTo: "acid reflux",
  },
  {
    pattern: /acid reflux/i,
    organId: "stomach",
    weight: 2,
    relatedTo: "acid reflux",
  },
  {
    pattern: /heartburn/i,
    organId: "stomach",
    weight: 2,
    relatedTo: "acid reflux",
  },
  {
    pattern: /epigastric/i,
    organId: "stomach",
    weight: 2,
    relatedTo: "upper abdominal discomfort",
  },
  // Nose / sinus
  {
    pattern:
      /\b(?:(?:paranasal|maxillary|frontal|ethmoid(?:al)?|sphenoid(?:al)?) sinus(?:es)?|sinus (?:pressure|pain|congestion|infection)|paranasal)\b/i,
    organId: "nose-sinus",
    weight: 3,
    relatedTo: "sinus",
  },
  {
    pattern: /\bsinusitis\b/i,
    organId: "nose-sinus",
    weight: 3,
    relatedTo: "sinus health",
  },
  {
    pattern: /\b(?:nasal|nose)\b/i,
    organId: "nose-sinus",
    weight: 2,
    relatedTo: "nasal health",
  },
  {
    pattern: /nasal cavity/i,
    organId: "nose-sinus",
    weight: 2,
    relatedTo: "nasal health",
  },
  {
    pattern: /\bsneezing\b/i,
    organId: "nose-sinus",
    weight: 1,
    relatedTo: "sneezing",
  },
  {
    pattern: /\b(?:nasal |sinus )?congestion\b/i,
    organId: "nose-sinus",
    weight: 1,
    relatedTo: "congestion",
  },
  {
    pattern: /runny nose/i,
    organId: "nose-sinus",
    weight: 1,
    relatedTo: "runny nose",
  },
  { pattern: /\b(?:brain|cerebral)\b/i, organId: "brain", weight: 2, relatedTo: "brain anatomy" },
  // Head / brain
  {
    pattern: /\bheadaches?\b/i,
    organId: "brain",
    weight: 2,
    relatedTo: "headache",
  },
  {
    pattern: /\bmigraines?\b/i,
    organId: "brain",
    weight: 2,
    relatedTo: "headache health",
  },
  {
    pattern: /\bvertigo\b/i,
    organId: "brain",
    weight: 1,
    relatedTo: "vertigo",
  },
  // Kidney
  {
    pattern: /\bkidneys?\b/i,
    organId: "kidney",
    weight: 2,
    relatedTo: "kidney health",
  },
  {
    pattern: /\brenal\b/i,
    organId: "kidney",
    weight: 2,
    relatedTo: "kidney health",
  },
  {
    pattern: /\bckd\b/i,
    organId: "kidney",
    weight: 3,
    relatedTo: "kidney function",
  },
  {
    pattern: /kidney stone/i,
    organId: "kidney",
    weight: 3,
    relatedTo: "kidney health",
  },
  // Liver
  {
    pattern: /\bliver\b/i,
    organId: "liver",
    weight: 2,
    relatedTo: "liver health",
  },
  {
    pattern: /\bhepatic\b/i,
    organId: "liver",
    weight: 2,
    relatedTo: "liver health",
  },
  {
    pattern: /\bjaundice\b/i,
    organId: "liver",
    weight: 2,
    relatedTo: "liver health",
  },
  {
    pattern: /fatty liver/i,
    organId: "liver",
    weight: 3,
    relatedTo: "liver health",
  },
  // Lung
  {
    pattern: /\blungs?\b/i,
    organId: "lung",
    weight: 2,
    relatedTo: "lung health",
  },
  {
    pattern: /\bpneumonia\b/i,
    organId: "lung",
    weight: 3,
    relatedTo: "lung infection pattern",
  },
  {
    pattern: /\basthma\b/i,
    organId: "lung",
    weight: 2,
    relatedTo: "breathing health",
  },
  {
    pattern: /\bcough(?:ing)?\b/i,
    organId: "lung",
    weight: 1,
    relatedTo: "cough",
  },
  {
    pattern: /shortness of breath/i,
    organId: "lung",
    weight: 1,
    relatedTo: "breathlessness",
  },
  // Heart
  {
    pattern: /\bhearts?\b/i,
    organId: "heart",
    weight: 2,
    relatedTo: "heart health",
  },
  {
    pattern: /\bcardiac\b/i,
    organId: "heart",
    weight: 2,
    relatedTo: "heart health",
  },
  {
    pattern: /chest pain/i,
    organId: "heart",
    weight: 1,
    relatedTo: "chest discomfort",
  },
  {
    pattern: /blood pressure/i,
    organId: "heart",
    weight: 1,
    relatedTo: "blood pressure",
  },
  {
    pattern: /\banemia\b/i,
    organId: "heart",
    weight: 2,
    relatedTo: "circulation health",
  },
  {
    pattern: /\banaemia\b/i,
    organId: "heart",
    weight: 2,
    relatedTo: "circulation health",
  },
  // Thyroid
  {
    pattern: thyroidTerm,
    organId: "thyroid",
    weight: 2,
    relatedTo: "thyroid health",
  },
  {
    pattern: /hypothyroid/i,
    organId: "thyroid",
    weight: 2,
    relatedTo: "thyroid function",
  },
  {
    pattern: /hyperthyroid/i,
    organId: "thyroid",
    weight: 2,
    relatedTo: "thyroid function",
  },
  // Pancreas / intestine / bladder / spleen
  {
    pattern: /\bdiabetes\b/i,
    organId: "pancreas",
    weight: 2,
    relatedTo: "blood sugar",
  },
  {
    pattern: /\b(?:pancreas|pancreatic|pancreatitis)\b/i,
    organId: "pancreas",
    weight: 2,
    relatedTo: "pancreas health",
  },
  {
    pattern: /\bintestin(?:e|es)\b/i,
    organId: "intestine",
    weight: 2,
    relatedTo: "intestinal health",
  },
  {
    pattern: /\bcolon\b/i,
    organId: "intestine",
    weight: 2,
    relatedTo: "colon health",
  },
  {
    pattern: /\bcolonoscopy\b/i,
    organId: "intestine",
    weight: 2,
    relatedTo: "colon health",
  },
  {
    pattern: /\bbladder\b/i,
    organId: "bladder",
    weight: 2,
    relatedTo: "bladder health",
  },
  {
    pattern: /\bspleen\b/i,
    organId: "spleen",
    weight: 2,
    relatedTo: "spleen health",
  },
];

function validOrgan(id: string): id is OrganId {
  return (ORGAN_IDS as ReadonlyArray<string>).includes(id);
}

export type OrganScore = {
  organId: OrganId;
  score: number;
  relatedTo: string | null;
  evidence: string[];
};

function tokenizeName(name: string): string[] {
  return name
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

/**
 * Short lab tokens (ALT, T3, ESR, ...) must match whole words — substring
 * matching fires inside unrelated names ("ast" in "fasting", "alt" in
 * "cobalt"). Longer distinctive names keep substring matching.
 */
function labMatchWeight(rawName: string, match: string, baseWeight: number): number | null {
  const normalized = match.toLowerCase();
  const matchTokens = normalized.split(/[^a-z0-9]+/).filter(Boolean);
  // "Parathyroid" is a different lab topic, despite containing "thyroid".
  if (normalized === "thyroid") return thyroidTerm.test(rawName) ? baseWeight : null;
  if (matchTokens.length === 1 && matchTokens[0].length <= 4) {
    // Plural-tolerant whole-word match: "RBCs" hits "rbc", "TSHs" hits "tsh".
    const tokens = tokenizeName(rawName);
    const token = matchTokens[0];
    const hit =
      tokens.includes(token) ||
      tokens.includes(`${token}s`) ||
      (token.endsWith("s") && tokens.includes(token.slice(0, -1)));
    return hit ? baseWeight : null;
  }
  return rawName.toLowerCase().includes(normalized) ? baseWeight : null;
}

export function labEvidence(lab: { canonicalName?: string; test?: string; flag?: string }): string {
  const canonical = (lab.canonicalName ?? "").trim();
  const printed = (lab.test ?? "").trim();
  // Prefer the canonical name; append the printed name only when it adds
  // information instead of repeating it ("Creatinine, Serum / Creatinine").
  const lowerCanonical = canonical.toLowerCase();
  const lowerPrinted = printed.toLowerCase();
  const displayName =
    canonical &&
    printed &&
    lowerCanonical !== lowerPrinted &&
    !lowerCanonical.includes(lowerPrinted) &&
    !lowerPrinted.includes(lowerCanonical)
      ? `${canonical} / ${printed}`
      : canonical || printed;

  const abnormal = lab.flag === "high" || lab.flag === "low";
  const line = `Lab: ${displayName}${abnormal ? ` (${lab.flag})` : ""}`;
  return line.length > 200 ? line.slice(0, 200) : line;
}

/**
 * Deterministic organ scoring.
 * - Labs weigh more than prose; `normal` labs contribute nothing.
 * - Each printed test contributes at most once per organ (highest weight),
 *   so repeats and overlapping aliases (FT3/T3) cannot inflate the score.
 * - Only an unambiguous named structure can select a model part.
 * - A lab-only organ needs score >= 3 (a real panel, not one weak number);
 *   keyword-backed organs pass at the confidence floor.
 * Returns at most MAX suggestions, strongest first (raw score breaks ties).
 */
export function suggestOrgans(
  labs: LabSignal[] = [],
  text = "",
  allowParts = true,
): VisualizationSuggestion[] {
  const safeLabs = Array.isArray(labs) ? labs : [];
  const scores = new Map<OrganId, OrganScore & { winWeight: number; hasKeyword: boolean }>();
  const bump = (
    organId: OrganId,
    points: number,
    relatedTo?: string | null,
    evidence?: string,
    fromKeyword = false,
  ) => {
    const current = scores.get(organId) ?? {
      organId,
      score: 0,
      relatedTo: null,
      evidence: [],
      winWeight: -1,
      hasKeyword: false,
    };
    current.score += points;
    if (relatedTo && points > current.winWeight) {
      current.winWeight = points;
      current.relatedTo = relatedTo;
    }
    if (fromKeyword) current.hasKeyword = true;
    if (evidence && !current.evidence.includes(evidence) && current.evidence.length < 6) {
      current.evidence.push(evidence);
    }
    scores.set(organId, current);
  };

  const contributedTests = new Set<string>();
  for (const lab of safeLabs) {
    if (!lab) continue;
    const rawName = `${lab.canonicalName ?? ""} ${lab.test ?? ""}`.trim();
    if (!rawName) continue;
    // Do not treat unflagged or indeterminate results as findings.
    if (lab.flag !== "high" && lab.flag !== "low") continue;
    const normName = rawName.toLowerCase().replace(/\s+/g, " ");
    const best = new Map<OrganId, number>();
    for (const entry of LAB_TO_ORGAN) {
      if (!validOrgan(entry.organId)) continue;
      const weight = labMatchWeight(rawName, entry.match, entry.weight);
      if (weight !== null) best.set(entry.organId, Math.max(best.get(entry.organId) ?? 0, weight));
    }
    for (const [organId, weight] of best) {
      const contributionKey = `${organId}::${normName}`;
      if (contributedTests.has(contributionKey)) continue;
      contributedTests.add(contributionKey);
      bump(organId, weight + 1, null, labEvidence(lab));
    }
  }

  // Keep a cue inside its own statement. Skip non-affirmative wording,
  // history, normal findings and ambiguous anatomical homonyms.
  const blocked =
    /\b(?:no|non(?![ -]?contrast\b)|not|nahi|nahin|without|neither|nor|denies|denied|negative|absent|absence|free of|normal|unremarkable|clear|intact|resolved|history|hx|h\/o|prior|previous|possible|possibly|probable|suspect(?:ed)?|unlikely|cannot|can't|exclude[ds]?|rule[ds]?[ -]out|evaluate for|screening|if|may|might|family|differential)\b|नहीं|[?]|\br\/o\b/i;
  const mentions = new Map<OrganId, Map<AnatomyPart, string>>();
  const ambiguous = new Set<OrganId>();
  const keywords = new Set<(typeof KEYWORD_TO_ORGAN)[number]>();
  // Join OCR wraps before checking negation. Only sentence punctuation
  // separates statements. Do not infer a side from a truncated document.
  const source = (text && text.length <= 100_000 ? text : "").replace(/\s+/g, " ").trim();
  const brainContext =
    /\b(?:brain|cerebral|intracranial|cranial|hydrocephalus|lateral ventricles?|mri head|ct head)\b/i.test(
      source,
    );
  const rightKidney =
    /\b(?:right (?:renal|kidney)|(?:renal|kidney) (?:cortex|capsule|hilum) (?:on (?:the )?)?right)\b/i;
  const leftKidney =
    /\b(?:left (?:renal|kidney)|(?:renal|kidney) (?:cortex|capsule|hilum) (?:on (?:the )?)?left)\b/i;
  const bothKidneys =
    /\b(?:bilateral (?:renal|kidneys?)|both kidneys|(?:left and right|right and left) (?:kidney|renal))\b/i;
  let hasRight = false;
  let hasLeft = false;
  const lines = source
    // Preserve negation and laterality across OCR abbreviations such as "No Rt. frontal sinus".
    .replace(/\b([lr]t?)\.\s*(?=[a-z])/gi, "$1 ")
    .replace(/\bH\.\s*pylori/gi, "H pylori")
    .split(/(?:[!;。।]|(?<!\d)\.|\.(?!\d))+|(?<=\?)/)
    .map((s) => s.trim())
    .filter(Boolean);
  for (const line of lines) {
    const skip = blocked.test(line);
    if (!skip) {
      hasRight ||= rightKidney.test(line) || bothKidneys.test(line);
      hasLeft ||= leftKidney.test(line) || bothKidneys.test(line);
      if (hasLeft && hasRight) {
        // Both sides mentioned: neither side-specific organ may select a
        // part; the unsided kidney overview represents the report.
        ambiguous.add("kidney");
        ambiguous.add("right-kidney");
      } else if (hasRight) {
        ambiguous.add("kidney");
      }
    }
    // Gastric tissue mentioned in another location cannot identify this lining.
    const outsideStomach =
      /\b(?:ectopic|heterotopi[ac]|extra[ -]?gastric|meckel|inlet patch|duoden(?:al|um)|ile(?:al|um)|jejun(?:um|al)|o?esophag(?:us|eal)|diverticul(?:um|a))\b/i.test(
        line,
      );
    const matched = new Set<OrganId>();
    for (const organ of ORGAN_IDS) {
      if (organ === "stomach" && outsideStomach) continue;
      for (const item of partsFor(organ)) {
        const hit = item.phrase?.exec(line);
        if (!hit) continue;
        if (organ === "heart" && brainContext && /ventricle/i.test(hit[0])) continue;
        if (organ === "bladder" && /\bgall[ -]?bladder\b/i.test(line)) continue;
        if (skip) {
          ambiguous.add(organ);
          continue;
        }
        matched.add(organ);
        const found = mentions.get(organ) ?? new Map<AnatomyPart, string>();
        found.set(item, hit[0]);
        mentions.set(organ, found);
        if (
          (organ === "nose-sinus" &&
            /\b(?:left|right|[lr]t?|anterior|posterior|middle|maxillary)\b|\b(?:front(?:al|o)|ethmoid(?:al|o)?|sphenoid(?:al|o)?)\b\s*(?:and\b|or\b|[\/,&+‐‑–-])/i.test(
              line,
            )) ||
          /\b(?:bilateral|both|either)\b/i.test(line) ||
          (item.side && (item.side === "left" ? /\bright\b/i : /\bleft\b/i).test(line)) ||
          /\b(?:head|tail|neck|body|ascending|descending|transverse|sigmoid|dome|base|mitral|aortic|pulmonary|tricuspid|cortex|hilum|capsule|ventricle|atrium)\s*(?:and|or|\/|&|,)\s*(?:head|tail|neck|body|ascending|descending|transverse|sigmoid|dome|base|mitral|aortic|pulmonary|tricuspid|cortex|hilum|capsule|ventricle|atrium)\b/i.test(
            line,
          )
        )
          ambiguous.add(organ);
      }
    }
    if (skip) continue;
    for (const entry of KEYWORD_TO_ORGAN) {
      if (
        entry.organId === "nose-sinus" &&
        /\b(?:pulmonary|vascular|chest|lung|venous) congestion\b/i.test(line) &&
        entry.relatedTo === "congestion"
      )
        continue;
      if (entry.organId === "stomach" && outsideStomach) continue;
      if (keywords.has(entry) || matched.has(entry.organId)) continue;
      // A right-kidney part on this line already represents the kidney
      // keyword there; do not also bump the left/unsided kidney organ,
      // unless the line is ambiguous (both sides), where the overview stays.
      if (
        entry.organId === "kidney" &&
        matched.has("right-kidney") &&
        !ambiguous.has("right-kidney")
      )
        continue;
      if (
        entry.organId === "nose-sinus" &&
        /\b(?:(?:renal|coronary|venous|cavernous|dural|sagittal|aortic|carotid) sinus|sinus (?:of|rhythm|tachycardia|bradycardia|arrhythmia|node|tract))\b/i.test(
          line,
        )
      )
        continue;
      if (
        entry.organId === "intestine" &&
        /\b(?:small (?:bowel|intestines?)|duodenum|ileum|jejunum)\b/i.test(line)
      )
        continue;
      if (entry.organId === "bladder" && /\bgall[ -]?bladder\b/i.test(line)) continue;
      if (
        (entry.organId === "kidney" || entry.organId === "stomach") &&
        /\b(?:gastric|renal) surface of (?:the )?spleen\b/i.test(line)
      )
        continue;
      const match = entry.pattern.exec(line);
      if (match) {
        keywords.add(entry);
        bump(entry.organId, entry.weight, entry.relatedTo, 'Text: "' + match[0].trim() + '"', true);
      }
    }
  }
  for (const [organ, found] of mentions) {
    const phrases = [...found.values()].map((phrase) => 'Text: "' + phrase + '"');
    bump(organ, 4, null, undefined, true);
    const score = scores.get(organ)!;
    score.evidence = [...phrases, ...score.evidence].slice(0, 6);
  }

  return [...scores.values()]
    .map((score) => {
      const found = mentions.get(score.organId);
      const part =
        allowParts && found?.size === 1 && !ambiguous.has(score.organId)
          ? [...found.keys()][0]
          : undefined;
      return {
        organId: score.organId,
        subRegion: part ? partKey(part) : null,
        relatedTo: score.relatedTo,
        // 4 points saturate to 1.0; lab-only organs need 3+ (a real panel).
        confidence: Math.min(1, Math.round((score.score / 4) * 100) / 100),
        evidence: score.evidence,
        laterality:
          part?.side ??
          (score.organId === "right-kidney" || (score.organId === "kidney" && hasRight && !hasLeft)
            ? ("right" as const)
            : ("unknown" as const)),
        rawScore: score.score,
        keywordBacked: score.hasKeyword,
      };
    })
    .filter(
      (s) =>
        s.confidence >= MIN_VISUALIZATION_CONFIDENCE &&
        (s.keywordBacked || s.rawScore >= 3) &&
        // Conflicting/both sides: keep only the unsided kidney overview.
        !(s.organId === "right-kidney" && hasLeft && hasRight),
    )
    .sort((a, b) => b.confidence - a.confidence || b.rawScore - a.rawScore)
    .slice(0, MAX_VISUALIZATIONS_PER_REPORT)
    .map((s) => ({
      organId: s.organId,
      subRegion: s.subRegion,
      relatedTo: s.relatedTo,
      confidence: s.confidence,
      evidence: s.evidence,
      laterality: s.laterality,
    }));
}
