import { logger } from "./logger.ts";
import { extractionPrompt } from "./prompts/extract.v1.ts";
import { getLLM, invokeWithRetry } from "./llm.ts";
import { extractedLabSchema, parseJsonArray, type ExtractedLab } from "./labs.ts";
import {
  UNTRUSTED_DOCUMENT_SYSTEM_RULE,
  groundExtractedLabsToOcr,
  wrapUntrustedDocument,
} from "../server/llm/index.ts";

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
function parseLabsDetailed(raw: string): {
  labs: ExtractedLab[];
  rejectedCount: number;
  parsedCount: number;
  parseFailed: boolean;
} {
  let parsed: unknown;
  try {
    parsed = parseJsonArray(raw);
  } catch {
    return { labs: [], rejectedCount: 0, parsedCount: 0, parseFailed: true };
  }
  if (!Array.isArray(parsed)) {
    return { labs: [], rejectedCount: 0, parsedCount: 0, parseFailed: true };
  }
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
  return {
    labs: out,
    rejectedCount: parsed.length - out.length,
    parsedCount: parsed.length,
    parseFailed: false,
  };
}

export function parseLabsLenient(raw: string): ExtractedLab[] {
  const detailed = parseLabsDetailed(raw);
  if (detailed.parseFailed) throw new Error("Model response did not contain a JSON array");
  if (detailed.labs.length === 0 && detailed.parsedCount > 0) {
    // Non-empty but nothing valid: retryable. An explicit [] is a
    // legitimate answer and returns empty without a retry.
    throw new Error("Model response contained no valid lab results");
  }
  return detailed.labs;
}

/**
 * U06 typed extraction outcomes: callers must be able to tell a
 * legitimate empty result apart from malformed model output, a
 * partially-rejected response, and a provider that never answered —
 * instead of one catch-all empty array for every failure.
 */
export type ExtractionOutcome = "ok" | "partial" | "no-results" | "malformed" | "unparseable";

export type TypedExtractionResult = {
  labs: ExtractedLab[];
  outcome: ExtractionOutcome;
  rejectedCount: number;
};

export async function extractStructuredLabsTyped(
  text: string,
  metadata?: LabExtractionMetadata,
  deps: { invoke?: (prompt: string) => Promise<string> } = {},
): Promise<TypedExtractionResult> {
  const invoke =
    deps.invoke ??
    (async (prompt: string) =>
      messageText(await invokeWithRetry(() => getLLM("extract").invoke(prompt))));
  let raw = "";
  let lastFailure: ExtractionOutcome = "unparseable";

  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      // Retry prompt carries only a prefix of the previous response: the
      // full text doubles token spend and risks truncating the correction.
      // Wrap raw report text with per-call nonce delimiters (T3.11) so embedded
      // document text cannot override system instructions.
      const wrapped = wrapUntrustedDocument(text);
      const prompt = `${UNTRUSTED_DOCUMENT_SYSTEM_RULE}\n\n${extractionPrompt(wrapped, metadata, attempt === 0 ? undefined : raw)}`;
      raw = await invoke(prompt);
      const detailed = parseLabsDetailed(raw);
      if (detailed.parseFailed) {
        lastFailure = "unparseable";
        throw new Error("Model response did not contain a JSON array");
      }
      if (detailed.parsedCount > 0 && detailed.labs.length === 0) {
        lastFailure = "malformed";
        throw new Error("Model response contained no valid lab results");
      }
      // T3.3 grounding: drop any refMin/refMax/refText not found in source text.
      const grounded = groundExtractedLabsToOcr(detailed.labs, text);
      const ungroundedValueCount = grounded.filter((g) => !g.valueGrounded).length;
      if (ungroundedValueCount > 0) {
        logger.warn(
          { ungroundedValueCount },
          "Lab extraction retained row(s) whose numeric value failed OCR grounding",
        );
      }
      const labs: ExtractedLab[] = grounded.map(({ flag, ...lab }) => ({
        test: lab.test,
        value: lab.value,
        unit: lab.unit,
        refMin: lab.refMin,
        refMax: lab.refMax,
        refText: lab.refText,
        flag: flag === "unknown" ? null : (flag ?? null),
        printedCritical: lab.printedCritical,
        patientAge: lab.patientAge,
        patientSex: lab.patientSex,
        reportDate: lab.reportDate ?? metadata?.reportDate,
        // Carry the R01 grounding verdict to storage; dropping it here
        // is what let ungrounded rows persist as ordinary results.
        valueGrounded: lab.valueGrounded,
        source: lab.source,
        sourceLab: lab.sourceLab ?? metadata?.sourceLab,
        sourceCountry: lab.sourceCountry ?? metadata?.sourceCountry,
      }));
      const outcome: ExtractionOutcome =
        detailed.parsedCount === 0 ? "no-results" : detailed.rejectedCount > 0 ? "partial" : "ok";
      return { labs, outcome, rejectedCount: detailed.rejectedCount };
    } catch (error) {
      logger.warn({ err: error, attempt: attempt + 1 }, "Lab extraction validation attempt failed");
    }
  }

  // Malformed model output must not prevent report ingestion, but the
  // caller now learns the failure class instead of guessing from [].
  return { labs: [], outcome: lastFailure, rejectedCount: 0 };
}

/** Stable server helper for the patient ingest flow and Lab Structure API. */
export async function extractStructuredLabs(
  text: string,
  metadata?: LabExtractionMetadata,
): Promise<ExtractedLab[]> {
  return (await extractStructuredLabsTyped(text, metadata)).labs;
}

export { messageText as llmMessageText };
