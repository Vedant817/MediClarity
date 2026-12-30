// P6: local lexical retrieval over the user's own documents.
//
// The MedGemma 2 edge workflow grounds answers in local reference documents
// with an on-device index. MediClarity's equivalent is a small BM25 index over
// the user's own report summaries and lab lines: no embedding service, no
// network, deterministic, and bounded. It supplements the deliberate
// "unspecified question -> most recent report" default; it never replaces it.
//
// Pure and testable: tokenize, score, rank.

export type SearchDocument = {
  id: string;
  text: string;
  label?: string | null;
  date?: string | null;
};

export type SearchHit = {
  id: string;
  score: number;
  label?: string | null;
  date?: string | null;
};

const STOPWORDS = new Set([
  "the",
  "a",
  "an",
  "and",
  "or",
  "of",
  "in",
  "on",
  "at",
  "to",
  "for",
  "with",
  "is",
  "was",
  "were",
  "are",
  "be",
  "been",
  "my",
  "me",
  "i",
  "you",
  "your",
  "it",
  "this",
  "that",
  "what",
  "when",
  "which",
  "how",
  "have",
  "has",
  "had",
  "do",
  "does",
  "did",
  "from",
  "about",
  "any",
  "all",
  "ever",
  "find",
  "search",
  "report",
  "reports",
  "result",
  "results",
  "lab",
  "labs",
  "test",
  "tests",
  "show",
  "tell",
  "there",
  "their",
  "they",
]);

/** Lowercase word tokens; pure numbers are dropped so values do not match. */
export function tokenize(text: string): string[] {
  return (text.toLowerCase().match(/[a-z][a-z0-9+#-]*/g) ?? []).filter(
    (token) => token.length >= 2 && !STOPWORDS.has(token),
  );
}

const K1 = 1.2;
const B = 0.75;

/**
 * Rank documents for a query with Okapi BM25. Only positive scores are
 * returned, at most `limit`, ties broken by id so the order is stable.
 */
export function rankDocuments(
  query: string,
  documents: SearchDocument[],
  options: { limit?: number; k1?: number; b?: number } = {},
): SearchHit[] {
  const limit = Math.max(1, Math.min(options.limit ?? 3, 10));
  // The classic defaults; overridable so they can be benchmarked.
  const k1 = options.k1 ?? K1;
  const b = options.b ?? B;
  const queryTerms = [...new Set(tokenize(query ?? ""))];
  if (queryTerms.length === 0 || documents.length === 0) return [];

  const tokenized = documents.map((document) => ({
    document,
    tokens: tokenize(document.text ?? ""),
  }));
  const totalLength = tokenized.reduce((sum, item) => sum + item.tokens.length, 0);
  const averageLength = totalLength / tokenized.length || 1;

  const documentFrequency = new Map<string, number>();
  for (const term of queryTerms) {
    let count = 0;
    for (const item of tokenized) if (item.tokens.includes(term)) count += 1;
    documentFrequency.set(term, count);
  }

  const hits: SearchHit[] = [];
  for (const item of tokenized) {
    let score = 0;
    const frequencies = new Map<string, number>();
    for (const token of item.tokens) frequencies.set(token, (frequencies.get(token) ?? 0) + 1);
    for (const term of queryTerms) {
      const frequency = frequencies.get(term) ?? 0;
      if (frequency === 0) continue;
      const df = documentFrequency.get(term) ?? 0;
      const idf = Math.log(1 + (tokenized.length - df + 0.5) / (df + 0.5));
      score +=
        idf *
        ((frequency * (k1 + 1)) /
          (frequency + k1 * (1 - b + (b * item.tokens.length) / averageLength)));
    }
    if (score > 0) {
      hits.push({
        id: item.document.id,
        score: Number(score.toFixed(4)),
        label: item.document.label ?? null,
        date: item.document.date ?? null,
      });
    }
  }

  return hits.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id)).slice(0, limit);
}
