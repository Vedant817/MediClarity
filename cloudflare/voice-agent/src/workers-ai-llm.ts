import {
  applyDeterministicMedicalRepairs,
  buildTranscriptRepairPrompt,
  extractRepairJson,
  needsLlmTranscriptRepair,
  recoverReportPrecautionRequest,
} from "./transcript-repair";

export type VoiceHistoryMessage = {
  role: "user" | "assistant";
  content: string;
};

const MAX_HISTORY_MESSAGES = 16;
const MAX_HISTORY_CHARS = 6_000;
const REPAIR_TIMEOUT_MS = 3_000;
const LLM_RETRY_DELAY_MS = 300;

function isRetryableLlmError(error: unknown): boolean {
  if (error instanceof Error && (error.name === "AbortError" || /aborted/i.test(error.message))) {
    return false;
  }
  if (!error || typeof error !== "object") return true;
  const status = (error as { status?: unknown }).status;
  return typeof status !== "number" || status === 408 || status === 429 || status >= 500;
}

function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason);
      return;
    }
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        reject(signal.reason);
      },
      { once: true },
    );
  });
}

/**
 * Keeps the most recent turns within a strict message and character budget so
 * long voice sessions stay responsive and never overflow model context.
 */
export function pruneHistory(
  history: VoiceHistoryMessage[],
  maxMessages = MAX_HISTORY_MESSAGES,
  maxChars = MAX_HISTORY_CHARS,
): VoiceHistoryMessage[] {
  const recent = history.slice(-maxMessages);
  const kept: VoiceHistoryMessage[] = [];
  let chars = 0;
  for (let i = recent.length - 1; i >= 0; i -= 1) {
    const msg = recent[i];
    const nextChars = chars + msg.content.length;
    if (kept.length > 0 && nextChars > maxChars) break;
    kept.push(msg);
    chars = nextChars;
  }
  kept.reverse();
  return kept;
}

export async function repairSpokenTranscript(
  ai: Ai,
  transcript: string,
  keyterms: string[],
  signal: AbortSignal,
): Promise<string> {
  const heuristic = recoverReportPrecautionRequest(transcript);
  if (heuristic) return heuristic;

  const deterministic = applyDeterministicMedicalRepairs(transcript, keyterms);
  if (!needsLlmTranscriptRepair(deterministic)) return deterministic;

  try {
    const result = await ai.run(
      "@cf/meta/llama-3.1-8b-instruct-fp8-fast",
      {
        messages: [
          { role: "system", content: buildTranscriptRepairPrompt(keyterms) },
          { role: "user", content: deterministic.slice(0, 1_000) },
        ],
        max_tokens: 160,
        temperature: 0,
      },
      { signal: AbortSignal.any([signal, AbortSignal.timeout(REPAIR_TIMEOUT_MS)]) },
    );
    const raw = typeof result.response === "string" ? result.response : "";
    const parsed = extractRepairJson(raw);
    if (parsed?.confident && parsed.cleaned) return parsed.cleaned;
    return recoverReportPrecautionRequest(parsed?.cleaned ?? "") ?? deterministic;
  } catch {
    return deterministic;
  }
}

export async function generateVoiceAnswer(
  ai: Ai,
  system: string,
  history: VoiceHistoryMessage[],
  transcript: string,
  signal: AbortSignal,
) {
  const messages = [
    { role: "system", content: system },
    ...pruneHistory(history),
    { role: "user", content: transcript },
  ];

  const runOnce = async () => {
    const result = await ai.run(
      "@cf/meta/llama-3.1-8b-instruct-fp8-fast",
      {
        messages,
        max_tokens: 700,
        temperature: 0.2,
      },
      { signal },
    );
    return typeof result.response === "string" ? result.response.trim() : "";
  };

  try {
    return await runOnce();
  } catch (error) {
    if (signal.aborted || !isRetryableLlmError(error)) throw error;
    const retryAfterSec = Number(
      (error as { headers?: { get?: (k: string) => string | null } })?.headers?.get?.(
        "retry-after",
      ),
    );
    const waitMs =
      Number.isFinite(retryAfterSec) && retryAfterSec > 0
        ? Math.min(2_000, Math.round(retryAfterSec * 1000))
        : LLM_RETRY_DELAY_MS;
    await abortableSleep(waitMs, signal);
    return runOnce();
  }
}
