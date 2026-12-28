const MINIMUM_WATCHDOG_MS = 12_000;
const MAXIMUM_WATCHDOG_MS = 90_000;
const EXPECTED_WORDS_PER_MINUTE = 145;
const WATCHDOG_GRACE_MS = 8_000;
const DEFAULT_MAX_CHUNK_CHARS = 190;

export function speechWatchdogMs(text: string): number {
  const wordCount = text.trim().split(/\s+/u).filter(Boolean).length;
  const expectedSpeechMs = (wordCount / EXPECTED_WORDS_PER_MINUTE) * 60_000;
  return Math.min(
    MAXIMUM_WATCHDOG_MS,
    Math.max(MINIMUM_WATCHDOG_MS, Math.ceil(expectedSpeechMs + WATCHDOG_GRACE_MS)),
  );
}

/**
 * Splits long spoken replies into sentence-aware chunks under `maxChars` so
 * browser Web Speech Synthesis starts speaking sooner, interrupts cleanly, and
 * avoids Chromium's long-utterance silent stall bug.
 */
export function splitSpeechChunks(text: string, maxChars = DEFAULT_MAX_CHUNK_CHARS): string[] {
  const normalized = text.replace(/\s+/g, " ").trim();
  if (!normalized) return [];
  const cap = Math.max(40, Math.floor(maxChars));
  if (normalized.length <= cap) return [normalized];

  // Keep abbreviations/decimals intact while splitting after ., !, ?, or Devanagari danda ।.
  const sentences = normalized.split(/(?<=[.!?।])\s+/u).filter(Boolean);
  const chunks: string[] = [];
  let current = "";

  const pushOversized = (segment: string) => {
    const words = segment.split(" ").filter(Boolean);
    let line = "";
    for (const word of words) {
      if (!line) {
        if (word.length <= cap) {
          line = word;
        } else {
          for (let offset = 0; offset < word.length; offset += cap) {
            chunks.push(word.slice(offset, offset + cap));
          }
        }
      } else if (line.length + 1 + word.length <= cap) {
        line = `${line} ${word}`;
      } else {
        chunks.push(line);
        if (word.length <= cap) {
          line = word;
        } else {
          for (let offset = 0; offset < word.length; offset += cap) {
            chunks.push(word.slice(offset, offset + cap));
          }
          line = "";
        }
      }
    }
    if (line) chunks.push(line);
  };

  for (const sentence of sentences) {
    if (!current) {
      if (sentence.length <= cap) current = sentence;
      else pushOversized(sentence);
    } else if (current.length + 1 + sentence.length <= cap) {
      current = `${current} ${sentence}`;
    } else {
      chunks.push(current);
      if (sentence.length <= cap) current = sentence;
      else {
        pushOversized(sentence);
        current = "";
      }
    }
  }
  if (current) chunks.push(current);
  return chunks;
}
