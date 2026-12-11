import { aiDisclaimer, ensureDisclaimer } from "./disclaimers.ts";
import { getLLM, invokeWithRetry } from "./llm.ts";
import { llmMessageText } from "./lab-extraction.ts";
import { logger } from "./logger.ts";
import {
  checkSummaryFaithfulness,
  safeCountSummary,
  templateSummary,
  type SummaryLab,
} from "./summary-guard.ts";

const patientFriendlyPrompt = (text: string) => `
You are a health-information assistant, not a doctor. Explain the supplied medical report in simple language. Do not diagnose, prescribe, or invent facts. Never name a condition, disease, deficiency, or possible cause for any finding. When the report does not contain an answer, say so plainly.

Structure the response as:
1. What this report was for
2. Main findings
3. What the report literally states and questions to ask a clinician
4. Key takeaways

End exactly with: "${aiDisclaimer("summary")}"

Report content:
"""${text}"""
`;

export async function summarizeReport(text: string): Promise<string> {
  const message = await invokeWithRetry(() =>
    getLLM("summary").invoke(patientFriendlyPrompt(text)),
  );
  const summary = llmMessageText(message).trim();
  if (!summary) throw new Error("The model returned an empty summary");

  // N4: the disclaimer is the only thing standing between this text and a
  // patient. The prompt asks for it, but a model can drop it, so the
  // application checks on the way out.
  return ensureDisclaimer(summary, "summary");
}

/** Machine-readable reason a summary degraded (gap F: never silent). */
export function classifySummaryFailure(err: unknown): string {
  // Structured fields first (status/code) - substring matching on messages
  // misclassifies (a token count of "4040" is not a missing model).
  const rec = (err ?? {}) as { status?: unknown; code?: unknown; message?: unknown };
  const status = typeof rec.status === "number" ? rec.status : undefined;
  const code = typeof rec.code === "string" ? rec.code : undefined;
  if (status === 404 || code === "model_not_found") return "model_not_found";
  if (code && /ECONNREFUSED|ENOTFOUND|ETIMEDOUT|ECONNRESET/.test(code)) {
    return "provider_unreachable";
  }
  if (status !== undefined && status >= 500) return "provider_unreachable";
  const msg = err instanceof Error ? err.message : String(rec.message ?? err ?? "");
  if (/Refusing to send PHI|refused in production/i.test(msg)) return "provider_refused";
  if (/\b404\b|model_not_found|does not exist/i.test(msg)) return "model_not_found";
  if (/ECONNREFUSED|ECONNRESET|fetch failed|timeout|timed out|ENOTFOUND|socket/i.test(msg)) {
    return "provider_unreachable";
  }
  return "provider_error";
}

export type SummaryResult =
  { summary: string; degraded: false } | { summary: string; degraded: true; reason: string };

/**
 * Summarize with a loud, visible floor: if the provider fails, log at
 * error level with a machine-readable reason and return the
 * deterministic template flagged degraded - callers persist the flag
 * and the UI shows it. Provider failure must never again look like a
 * successful model summary (retired-model incident, gap F).
 */
export async function summarizeWithFallback(
  text: string,
  labs: SummaryLab[],
  deps: { summarize?: (text: string) => Promise<string> } = {},
): Promise<SummaryResult> {
  const summarize = deps.summarize ?? summarizeReport;
  return settleSummary(summarize(text), labs);
}

/**
 * Settle an already-started summary promise against normalized labs.
 * Callers that needlabs for the fallback should START the summary
 * promise before extraction (so the round-trip overlaps extraction
 * instead of serializing after it - QA2 F2) and settle it here.
 * Attach a no-op catch immediately after starting the promise to avoid
 * unhandled-rejection noise while extraction runs.
 */
export async function settleSummary(
  summaryPromise: Promise<string>,
  labs: SummaryLab[],
): Promise<SummaryResult> {
  try {
    return { summary: await summaryPromise, degraded: false };
  } catch (err) {
    const reason = classifySummaryFailure(err);
    logger.error({ err, reason }, "summary_provider_failed_degraded_to_template");
    // The template restates printed names/units verbatim, so a hostile or
    // odd printed name can itself fail faithfulness ("you have ...", a
    // dose-like unit). Check it; if it fails, drop to curated names only.
    const templated = templateSummary(labs);
    const summary = checkSummaryFaithfulness(templated, labs).faithful
      ? templated
      : safeCountSummary(labs);
    return { summary, degraded: true, reason };
  }
}
