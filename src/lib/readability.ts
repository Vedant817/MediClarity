// P6: readability for patient-facing copy.
//
// The clinical-summarization literature measures patient information on
// plain-language instruments (the scoping review PMC10716777; PDSQI-9). We
// cannot run a human instrument, but we can compute the standard Flesch
// reading ease and Flesch-Kincaid grade deterministically and hold our own copy
// to a ceiling. The syllable count is a documented heuristic, so the score is a
// gate, not a claim of comprehension.
//
// References: Flesch (1948, J Appl Psychol); Kincaid et al. (1975, Navy
// Technical Training Command research report).

export type Readability = {
  words: number;
  sentences: number;
  syllables: number;
  readingEase: number;
  gradeLevel: number;
};

/** Vowel-group heuristic: count groups, drop a trailing silent e, floor at 1. */
export function syllablesIn(word: string): number {
  const letters = word.toLowerCase().replace(/[^a-z]/g, "");
  if (!letters) return 0;
  const groups = letters.match(/[aeiouy]+/g) ?? [];
  let count = groups.length;
  if (count > 1 && letters.endsWith("e") && !letters.endsWith("le")) count -= 1;
  return Math.max(1, count);
}

export function readability(text: string): Readability | null {
  const raw = String(text ?? "").trim();
  if (!raw) return null;
  // URLs and email addresses are not prose; scoring them measures the link,
  // not the sentence.
  const clean = raw
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/\S+@\S+/g, " ")
    .trim();
  if (!clean) return null;
  const words = clean.match(/[A-Za-z0-9][A-Za-z0-9'-]*/g) ?? [];
  if (words.length === 0) return null;
  // Sentence-ish units: terminal punctuation, or the whole text.
  const sentences = Math.max(1, (clean.match(/[.!?]+(?:\s|$)/g) ?? []).length);
  const syllables = words.reduce((sum, word) => sum + syllablesIn(word), 0);
  const wordsPerSentence = words.length / sentences;
  const syllablesPerWord = syllables / words.length;
  return {
    words: words.length,
    sentences,
    syllables,
    readingEase: Number((206.835 - 1.015 * wordsPerSentence - 84.6 * syllablesPerWord).toFixed(1)),
    gradeLevel: Number((0.39 * wordsPerSentence + 11.8 * syllablesPerWord - 15.59).toFixed(1)),
  };
}
