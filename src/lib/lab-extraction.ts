import { logger } from "./logger.ts";
import { extractionPrompt } from "./prompts/extract.v1.ts";
import { getLLM, invokeWithRetry } from "./llm.ts";
import { extractedLabSchema, parseJsonArray, type ExtractedLab } from "./labs.ts";

export type LabExtractionMetadata = {
  sourceLab?: string;
  sourceCountry?: string;
  reportDate?: string;
};

function messageText(message: unknown): string {
  if (typeof message === "string") return message;
  if (message && typeof message === "object" && "content" in message) {
    const content = (message as { content: unknown }).content;
    if (typeof content === "string") return content;
    if (Array.isArray(content)) {
      return content
        .map((part) =>
          typeof part === "string"
            ? part
            : part && typeof part === "object" && "text" in part
              ? String(part.text)
              : "",
        )
        .join("");
    }
  }
  return "";
}
/**
 * Lenient array parsing: one malformed item (e.g. flag "borderline") must
 * not discard seventeen good labs. Each item is validated independently;
 * models also get flag casing/whitespace normalized first, since the
 * deterministic normalizer recomputes flags from ranges anyway.
 */
export function parseLabsLenient(raw: string): ExtractedLab[] {
  const parsed = parseJsonArray(raw);
  if (!Array.isArray(parsed)) throw new Error("Model response did not contain a JSON array");
  const out: ExtractedLab[] = [];
  for (const item of parsed) {
    const candidate =
      item && typeof item === "object" && !Array.isArray(item)
        ? {
            ...item,
            flag:
              typeof (item as { flag?: unknown }).flag === "string"
                ? (item as { flag: string }).flag.trim().toLowerCase()
                : (item as { flag?: unknown }).flag,
          }
        : item;
    const single = extractedLabSchema.safeParse(candidate);
    if (single.success) out.push(single.data);
  }
  if (out.length === 0 && parsed.length > 0) {
    // Non-empty but nothing valid: retryable. An explicit [] is a
    // legitimate answer and returns empty without a retry.
    throw new Error("Model response contained no valid lab results");
  }
  return out;
}

/** Stable server helper for the patient ingest flow and Lab Structure API. */
export async function extractStructuredLabs(
  text: string,
  metadata?: LabExtractionMetadata,
): Promise<ExtractedLab[]> {
  let raw = "";

  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      // Retry prompt carries only a prefix of the previous response: the
      // full text doubles token spend and risks truncating the correction.
      const prompt = extractionPrompt(text, metadata, attempt === 0 ? undefined : raw);
      raw = messageText(await invokeWithRetry(() => getLLM("extract").invoke(prompt)));
      const labs = parseLabsLenient(raw);
      return labs.map((lab) => ({
        ...lab,
        reportDate: lab.reportDate ?? metadata?.reportDate,
        sourceLab: lab.sourceLab ?? metadata?.sourceLab,
        sourceCountry: lab.sourceCountry ?? metadata?.sourceCountry,
      }));
    } catch (error) {
      logger.warn({ err: error, attempt: attempt + 1 }, "Lab extraction validation attempt failed");
    }
  }

  // Malformed model output must not prevent report ingestion.
  return [];
}

export { messageText as llmMessageText };
