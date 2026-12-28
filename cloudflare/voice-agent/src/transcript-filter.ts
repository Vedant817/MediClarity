const NOISE_ONLY =
  /^(?:\[?(?:noise|background noise|music|silence|inaudible|blank_audio|applause|laughter)\]?|(?:uh+|um+|hmm+|mm+|ah+|er+)[.!?\s]*)$/iu;

const NOISE_BRACKET_RE =
  /\[(?:noise|background noise|music|silence|inaudible|blank_audio|applause|laughter)\]/giu;

// Known Whisper hallucination strings emitted on quiet/noisy frames.
const WHISPER_HALLUCINATION_RE =
  /^(?:thanks?\s+for\s+watching[.!]?|thank\s+you\s+for\s+watching[.!]?|please\s+subscribe[.!]?|subscribe\s+to\s+(?:my|our)\s+channel[.!]?|like\s+and\s+subscribe[.!]?|subtitles?\s+by\b.{0,40}|transcribed\s+by\b.{0,40}|amara\.org\b.{0,40}|www\.\S+|[\s♪♫]+)$/iu;

const LAB_TOKEN =
  /^(?:mc[hvc]|mchc|mpv|rdw|wbc|rbc|plt|hgb|hb|hba1c|t[034]|tsh|hdl|ldl|sgot|sgpt|bun|egfr|mng|ng|pg|ml|mg|dl|iu|mmol|tru|fg)$/i;

const INTENT_WORD =
  /\b(reports?|records?|labs?|results?|precautions?|medications?|medicines?|meds|pills?|tablets?|dose|doses|appointments?|visits?|hemoglobin|haemoglobin|hba1c|thyroid|tsh|cholesterol|ldl|hdl|triglycerides?|diabetes|sugar|glucose|creatinine|egfr|kidney|liver|bilirubin|sgot|sgpt|alt|ast|vitamin|ferritin|iron|platelets?|wbc|rbc|cbc|uric|calcium|sodium|potassium|urine|scan|xray|ecg|recent|latest|last|trend|trends|compare|summary|summarize|normal|high|low|abnormal|critical|range|doctor|clinic|mera|meri|mere|dawa|goli|jaanch|batao)\b/giu;

const QUESTION_WORD =
  /\b(what|what's|whats|how|why|when|where|which|who|should|could|please|tell|explain|based|summarize|compare|show|list|check|read|discuss|kya|kab|kaise|kitna|kitni)\b/iu;

const INDIC_SCRIPT =
  /\p{Script=Devanagari}|\p{Script=Gurmukhi}|\p{Script=Bengali}|\p{Script=Tamil}|\p{Script=Telugu}|\p{Script=Gujarati}|\p{Script=Kannada}|\p{Script=Malayalam}/u;

const WORD_RE = /\p{L}{2,}/gu;
const MULTI_SPACE_RE = /\s+/g;

function tokens(value: string): string[] {
  return value
    .split(/[\s,;:/|]+/u)
    .map((token) => token.replace(/[^\p{L}\p{N}%]+/gu, ""))
    .filter(Boolean);
}

export function isHallucinatedWhisperPhrase(value: string): boolean {
  const trimmed = value.replace(MULTI_SPACE_RE, " ").trim();
  if (!trimmed) return false;
  return WHISPER_HALLUCINATION_RE.test(trimmed);
}

export function isHallucinatedLabDump(value: string): boolean {
  const parts = tokens(value);
  if (parts.length < 6) return false;
  let labish = 0;
  let short = 0;
  for (const part of parts) {
    if (LAB_TOKEN.test(part)) labish += 1;
    if (part.length <= 4) short += 1;
  }
  return labish >= 3 && short / parts.length >= 0.55;
}

export function looksLikeWordSalad(value: string): boolean {
  const words = value.toLowerCase().match(WORD_RE) ?? [];
  if (words.length < 8) return false;
  const intents = value.match(INTENT_WORD)?.length ?? 0;
  if (intents >= 2) return false;
  if (QUESTION_WORD.test(value) && intents >= 1) return false;
  return intents <= 1;
}

export function spokenRequestScore(value: string): number {
  const text = value.replace(MULTI_SPACE_RE, " ").trim();
  if (
    !text ||
    isHallucinatedLabDump(text) ||
    isHallucinatedWhisperPhrase(text) ||
    looksLikeWordSalad(text)
  ) {
    return 0;
  }
  const words = text.match(WORD_RE) ?? [];
  if (!words.length) return 0;
  let score = 2;
  const intents = text.match(INTENT_WORD)?.length ?? 0;
  score += Math.min(4, intents * 2);
  if (QUESTION_WORD.test(text)) score += 2;
  if (words.length >= 6) score += 1;
  if (INDIC_SCRIPT.test(text) && words.length >= 2) score += 4;
  return score;
}

export function isPlausibleSpokenRequest(value: string): boolean {
  return spokenRequestScore(value) >= 4;
}

export function cleanVoiceTranscript(value: string): string | null {
  const cleaned = value
    .replace(NOISE_BRACKET_RE, " ")
    .replace(MULTI_SPACE_RE, " ")
    .trim()
    .slice(0, 2_000);
  if (
    !cleaned ||
    NOISE_ONLY.test(cleaned) ||
    isHallucinatedLabDump(cleaned) ||
    isHallucinatedWhisperPhrase(cleaned)
  ) {
    return null;
  }
  return cleaned;
}

export function pcm16Rms(chunk: ArrayBuffer): number {
  const sampleCount = Math.floor(chunk.byteLength / 2);
  if (sampleCount === 0) return 0;
  const samples = new Int16Array(chunk, 0, sampleCount);
  let energy = 0;
  for (let i = 0; i < sampleCount; i += 1) {
    const normalized = samples[i] / 32768;
    energy += normalized * normalized;
  }
  return Math.sqrt(energy / sampleCount);
}
