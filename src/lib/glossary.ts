/**
 * F07 personal medical glossary (Stage 3, reliability plan §6).
 *
 * A reviewed term registry: an entry is publishable only with a
 * source (URL or in-repo path), a named reviewer and a review date.
 * The seeded entries migrate the already-published MediClarity
 * lab-test explainer texts verbatim — no new clinical claims. Terms
 * that resolve only to a curated analyte (no reviewed explanation
 * yet) surface their identity (canonical name / LOINC long name)
 * with explanation=null rather than an invented definition.
 *
 * General education stays strictly separate from personal results:
 * callers attach the reader's own latest value (with the range
 * their lab printed, or the not-provided copy) in their own block.
 */
import { z } from "zod";
import rawGlossary from "../data/glossary.v1.json" with { type: "json" };
import {
  findAnalyteByName,
  getAnalyteByLocalCode,
  normalizeAnalyteName,
  type Analyte,
} from "./analyte-table.ts";

const GLOSSARY_LEVELS = ["simple", "standard", "detailed"] as const;
export type GlossaryLevel = (typeof GLOSSARY_LEVELS)[number];
export { GLOSSARY_LEVELS };

const entrySchema = z
  .object({
    slug: z.string().trim().min(1).max(64),
    term: z.string().trim().min(1).max(120),
    fullName: z.string().trim().min(1).max(200),
    aliases: z.array(z.string().trim().min(1)).default([]),
    canonicalNames: z.array(z.string().trim().min(1)).default([]),
    levels: z
      .object({
        simple: z.string().trim().min(1),
        standard: z.string().trim().min(1),
        detailed: z.string().trim().min(1).optional(),
      })
      .strict(),
    whyRepeated: z.string().trim().optional(),
    commonlyPrintedUnits: z.array(z.string()).default([]),
    relatedTerms: z.array(z.string().trim().min(1)).default([]),
    source: z
      .object({
        label: z.string().trim().min(1),
        url: z.string().url().nullable().default(null),
        path: z.string().trim().startsWith("/").nullable().default(null),
      })
      .strict(),
    review: z
      .object({
        status: z.enum(["reviewed", "pending"]),
        reviewer: z.string().trim().min(1).nullable(),
        reviewedAt: z.string().trim().nullable(),
      })
      .strict(),
    languages: z.array(z.string().trim().min(2).max(8)).default(["en"]),
  })
  .strict();

const registrySchema = z
  .object({
    version: z.string().trim().min(1),
    description: z.string().optional(),
    entries: z.array(entrySchema).min(1),
  })
  .strict();

export type GlossaryEntry = z.infer<typeof entrySchema>;
export type GlossaryRegistry = z.infer<typeof registrySchema>;

export class GlossaryRegistryError extends Error {}

/**
 * Structural rules zod cannot express, including the publish gate:
 * no source, no reviewer, or no review date means the entry does
 * not ship. Exported so tests can drive broken copies through it.
 */
export function validateGlossaryRegistry(registry: GlossaryRegistry): void {
  const slugs = new Set<string>();
  const aliasOwners = new Map<string, string>();
  for (const entry of registry.entries) {
    if (slugs.has(entry.slug)) {
      throw new GlossaryRegistryError(`duplicate glossary slug "${entry.slug}"`);
    }
    slugs.add(entry.slug);
    const hasSource =
      (entry.source.url !== null && entry.source.url !== "") ||
      (entry.source.path !== null && entry.source.path !== "");
    if (!hasSource) {
      throw new GlossaryRegistryError(
        `${entry.slug}: a published term needs a source URL or in-repo path`,
      );
    }
    if (entry.review.status !== "reviewed" || !entry.review.reviewer || !entry.review.reviewedAt) {
      throw new GlossaryRegistryError(
        `${entry.slug}: a published term needs review status, reviewer and review date`,
      );
    }
    const reviewedMs = Date.parse(entry.review.reviewedAt);
    if (!Number.isFinite(reviewedMs)) {
      throw new GlossaryRegistryError(`${entry.slug}: review date is not a valid date`);
    }
    const keys = [normalizeAnalyteName(entry.term), ...entry.aliases.map(normalizeAnalyteName)];
    for (const key of keys) {
      const owner = aliasOwners.get(key);
      if (owner && owner !== entry.slug) {
        throw new GlossaryRegistryError(
          `glossary alias "${key}" is claimed by both "${owner}" and "${entry.slug}"`,
        );
      }
      aliasOwners.set(key, entry.slug);
    }
  }
}

export function parseGlossaryRegistry(raw: unknown): GlossaryRegistry {
  const parsed = registrySchema.parse(raw);
  validateGlossaryRegistry(parsed);
  return parsed;
}

export const glossaryRegistry: GlossaryRegistry = parseGlossaryRegistry(rawGlossary);

const bySlug = new Map(glossaryRegistry.entries.map((e) => [e.slug, e]));
const byTermKey = new Map<string, GlossaryEntry>();
for (const entry of glossaryRegistry.entries) {
  byTermKey.set(normalizeAnalyteName(entry.term), entry);
  for (const alias of entry.aliases) byTermKey.set(normalizeAnalyteName(alias), entry);
}

export function getGlossaryEntryBySlug(slug: string): GlossaryEntry | null {
  return bySlug.get(slug) ?? null;
}

export type GlossaryCandidate = {
  /** "term" = reviewed glossary entry; "analyte" = identity only, no published explanation. */
  kind: "term" | "analyte";
  entry: GlossaryEntry | null;
  analyte: Analyte | null;
  /** Canonical names whose latest personal result may be attached. */
  canonicalNames: string[];
};

/**
 * Resolve a free-text term to candidates without ever guessing
 * between meanings: a glossary hit and an analyte hit merge only
 * when the entry explicitly maps that canonical analyte; otherwise
 * both come back for the reader to choose between.
 */
export function findGlossaryCandidates(
  term: string,
  entries: GlossaryEntry[] = glossaryRegistry.entries,
): GlossaryCandidate[] {
  const key = normalizeAnalyteName(term);
  if (!key) return [];
  const termMap =
    entries === glossaryRegistry.entries
      ? byTermKey
      : new Map<string, GlossaryEntry>(
          entries.flatMap((e) => [
            [normalizeAnalyteName(e.term), e] as [string, GlossaryEntry],
            ...e.aliases.map((a) => [normalizeAnalyteName(a), e] as [string, GlossaryEntry]),
          ]),
        );
  const entry = termMap.get(key) ?? null;
  const analyte = findAnalyteByName(term) ?? getAnalyteByLocalCode(term.trim().toUpperCase());
  const candidates: GlossaryCandidate[] = [];

  if (entry) {
    const mergedAnalyte =
      analyte && entry.canonicalNames.includes(analyte.canonicalName)
        ? analyte
        : analyteIntoEntry(entry);
    candidates.push({
      kind: "term",
      entry,
      analyte: mergedAnalyte,
      canonicalNames: entry.canonicalNames,
    });
  }
  if (analyte) {
    const alreadyMerged = entry !== null && entry.canonicalNames.includes(analyte.canonicalName);
    if (!alreadyMerged) {
      candidates.push({
        kind: "analyte",
        entry: null,
        analyte,
        canonicalNames: [analyte.canonicalName],
      });
    }
  }
  return candidates;
}

function analyteIntoEntry(entry: GlossaryEntry): Analyte | null {
  // Representative analyte for identity display when the entry maps
  // exactly one canonical name and it exists in the curated table.
  if (entry.canonicalNames.length !== 1) return null;
  return findAnalyteByName(entry.canonicalNames[0]) ?? null;
}

export function explainAtLevel(
  entry: GlossaryEntry,
  level: GlossaryLevel,
): { text: string; levelUsed: GlossaryLevel; levelNote: string | null } {
  if (level === "detailed" && entry.levels.detailed) {
    return { text: entry.levels.detailed, levelUsed: "detailed", levelNote: null };
  }
  if (level === "detailed") {
    return {
      text: entry.levels.standard,
      levelUsed: "standard",
      levelNote:
        "A detailed explanation is not published for this term yet; showing the standard one.",
    };
  }
  return { text: entry.levels[level], levelUsed: level, levelNote: null };
}

export function listGlossaryEntries(): GlossaryEntry[] {
  return [...glossaryRegistry.entries].sort((a, b) => a.term.localeCompare(b.term));
}
