import { detectTurnControlIntent } from "./languages.ts";
import { spokenRequestScore } from "./transcript-filter.ts";
import { isEmergencyUtterance } from "./voice-safety.ts";

const REPORT_HINT = /\b(reports?|records?|results?|motrophs?|motroffs?|motrops?)\b/iu;
const PRECAUTION_HINT = /\b(precautions?|precaution|prevention)\b/iu;
const RECENT_HINT = /\b(last|latest|recent|three|four|3|4)\b/iu;

// Deterministic Indian-English and Hinglish ASR normalizations. Only clear,
// unambiguous phonetic spellings of lab tests/medications are listed — never
// guess between two different medications.
const ASR_MEDICAL_REPLACEMENTS: ReadonlyArray<readonly [RegExp, string]> = [
  [/\b(?:h\s*b\s*a\s*1\s*c|hb\s*1\s*ac|hemo(?:globin)?\s*a\s*one\s*c|a\s*one\s*c)\b/giu, "HbA1c"],
  [/\b(?:hemogobin|haemoglobin|hemo\s+globin)\b/giu, "hemoglobin"],
  [/\b(?:t\s*s\s*h)\b/giu, "TSH"],
  [/\b(?:l\s*d\s*l)\b/giu, "LDL"],
  [/\b(?:h\s*d\s*l)\b/giu, "HDL"],
  [/\b(?:e\s*g\s*f\s*r)\b/giu, "eGFR"],
  [/\b(?:s\s*g\s*o\s*t)\b/giu, "SGOT"],
  [/\b(?:s\s*g\s*p\s*t)\b/giu, "SGPT"],
  [/\b(?:c\s*b\s*c)\b/giu, "CBC"],
  [/\b(?:v\s*l\s*d\s*l)\b/giu, "VLDL"],
  [/\b(?:c\s*r\s*p)\b/giu, "CRP"],
  [/\b(?:e\s*s\s*r)\b/giu, "ESR"],
  [/\b(?:vitamin\s+b\s*twelve|vit\s*b\s*12|b\s+12)\b/giu, "Vitamin B12"],
  [/\b(?:vitamin\s+d\s*three|vit\s*d\s*3)\b/giu, "Vitamin D3"],
  [/\b(?:vit\s*d|vitamin\s+day)\b/giu, "Vitamin D"],
  [/\b(?:creatin\s+in|creating\s+in|kreatinin|creatinin)\b/giu, "creatinine"],
  [/\b(?:colesterol|cholestrol)\b/giu, "cholesterol"],
  [/\b(?:try\s*glycerides?|triglycerid)\b/giu, "triglycerides"],
  [/\b(?:met\s+form\s+in)\b/giu, "Metformin"],
  [/\b(?:metformin\s*x\s*r)\b/giu, "Metformin XR"],
  [/\b(?:atorva\s+statin|atorvastatine)\b/giu, "Atorvastatin"],
  [/\b(?:rosuva\s+statin)\b/giu, "Rosuvastatin"],
  [/\b(?:thyro\s+norm)\b/giu, "Thyronorm"],
  [/\b(?:levo\s+thyroxine)\b/giu, "Levothyroxine"],
  [/\b(?:amlo\s+dipine)\b/giu, "Amlodipine"],
  [/\b(?:telmi\s+sartan)\b/giu, "Telmisartan"],
  [/\b(?:panto\s+prazole)\b/giu, "Pantoprazole"],
  [/\b(?:glime\s+piride)\b/giu, "Glimepiride"],
  [/\b(?:motrophs?|motroffs?|motrops?)\b/giu, "reports"],
];

const GARBLE_SIGNAL_RE =
  /\b(?:motrophs?|motroffs?|motrops?|hemo\s*a\s*one\s*c|creating\s+in|vitamin\s+day|three to five or four|use of shifting)\b/iu;

function normalizeKey(value: string): string {
  return value.toLocaleLowerCase().replace(/[^a-z0-9]/g, "");
}

export function applyDeterministicMedicalRepairs(
  transcript: string,
  keyterms: string[] = [],
): string {
  let text = transcript.replace(/\s+/g, " ").trim();
  if (!text) return "";

  for (const [pattern, replacement] of ASR_MEDICAL_REPLACEMENTS) {
    pattern.lastIndex = 0;
    text = text.replace(pattern, replacement);
  }

  // Exact punctuation/spacing-insensitive restoration for patient keyterms
  // (e.g. "metformin xr" -> "Metformin XR") without fuzzy drug swapping.
  if (keyterms.length > 0) {
    const byCompact = new Map<string, string>();
    for (const term of keyterms) {
      const key = normalizeKey(term);
      if (key.length >= 4 && !byCompact.has(key)) byCompact.set(key, term);
    }
    if (byCompact.size > 0) {
      const lower = text.toLocaleLowerCase();
      for (const [compact, canonical] of byCompact) {
        if (canonical.length < 4) continue;
        // Skip terms already present with exact casing.
        if (text.includes(canonical)) continue;
        const idx = lower.indexOf(canonical.toLocaleLowerCase());
        if (idx >= 0) {
          const before = idx === 0 ? "" : text[idx - 1];
          const after = text[idx + canonical.length] ?? "";
          const leftBound = !before || /[\s,.;:!?()/-]/.test(before);
          const rightBound = !after || /[\s,.;:!?()/-]/.test(after);
          if (leftBound && rightBound) {
            text = `${text.slice(0, idx)}${canonical}${text.slice(idx + canonical.length)}`;
          }
        } else if (compact.length >= 6) {
          // Safe two-token join only when contiguous alphanumeric matches exactly.
          const spaced = text.match(/\b([A-Za-z0-9]+)\s+([A-Za-z0-9]+)\b/g);
          if (spaced) {
            for (const pair of spaced) {
              if (normalizeKey(pair) === compact) {
                text = text.replace(pair, canonical);
                break;
              }
            }
          }
        }
      }
    }
  }

  return text.replace(/\s+/g, " ").trim();
}

/**
 * Fast-path gate: returns false when the transcript is already clear enough
 * (or is an emergency / short control utterance), skipping an unnecessary
 * Llama repair round-trip and cutting turn latency roughly in half.
 */
export function needsLlmTranscriptRepair(transcript: string): boolean {
  const cleaned = transcript.replace(/\s+/g, " ").trim();
  if (!cleaned) return false;
  if (isEmergencyUtterance(cleaned)) return false;
  if (detectTurnControlIntent(cleaned, true).kind !== "none") return false;
  if (GARBLE_SIGNAL_RE.test(cleaned)) return true;
  const words = cleaned.match(/\p{L}{2,}/gu) ?? [];
  if (words.length <= 2) return false;
  const score = spokenRequestScore(cleaned);
  return score < 6;
}

export function recoverReportPrecautionRequest(transcript: string): string | null {
  const text = transcript.replace(/\s+/g, " ").trim();
  if (!text) return null;
  if (!REPORT_HINT.test(text) || !PRECAUTION_HINT.test(text)) return null;
  const wantsRecentSlice = RECENT_HINT.test(text);
  return wantsRecentSlice
    ? "Based on my last three or four reports, what precautions should I take?"
    : "Based on my recent reports, what precautions should I take?";
}

export function parseRepairedTranscript(
  value: unknown,
): { cleaned: string; confident: boolean } | null {
  if (!value || typeof value !== "object") return null;
  const cleaned = (value as { cleaned?: unknown }).cleaned;
  const confident = (value as { confident?: unknown }).confident;
  if (typeof cleaned !== "string") return null;
  const text = cleaned.replace(/\s+/g, " ").trim().slice(0, 500);
  if (!text) return null;
  return { cleaned: text, confident: confident === true };
}

export function extractRepairJson(raw: string): { cleaned: string; confident: boolean } | null {
  const match = raw.match(/\{[\s\S]*\}/u);
  if (!match) return null;
  try {
    return parseRepairedTranscript(JSON.parse(match[0]));
  } catch {
    return null;
  }
}

export function buildTranscriptRepairPrompt(keyterms: string[]): string {
  const vocabulary = keyterms.slice(0, 24).join(", ");
  return `You repair noisy speech-to-text for a health-information voice assistant. You do not answer medical questions.

Return JSON only: {"cleaned":"string","confident":true|false}

Rules:
- Recover the patient's most likely request from a messy transcript.
- Prefer ordinary requests: last few reports, precautions, medications, appointments, or a named lab/medicine.
- If the transcript mentions reports and precautions, cleaned must be a clear request to summarize the last few reports and describe precautions from those findings.
- Map near-misses such as motrophs/motroffs to reports, procedure to precautions when reports are also mentioned, and "three to five or four" to "three or four".
- Keep medication and lab names from this vocabulary when present: ${vocabulary || "none"}.
- If meaning is not recoverable, return {"cleaned":"","confident":false}.
- Never diagnose, never invent facts, never add questions for a doctor.`;
}
