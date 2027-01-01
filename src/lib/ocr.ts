import { serverEnv } from "./env.ts";
import { classifyProviderError } from "./provider-errors.ts";
import { Mistral } from "@mistralai/mistralai";
import { fixtureOcrResult, fixturesEnabled } from "./fixtures.ts";

// The client is built on first use rather than at module scope: importing this
// module must not fail because configuration is incomplete, and a build-time
// import must not freeze the key into the module graph.
let client: Mistral | undefined;

function mistralClient(): Mistral {
  if (!client) {
    const apiKey = serverEnv.MISTRAL_API_KEY;
    if (!apiKey) throw new Error("MISTRAL_API_KEY is not configured");
    client = new Mistral({ apiKey });
  }
  return client;
}

export function ocrSettings(textLayer: boolean) {
  if (textLayer) return { ocrProvider: "pdf-text", ocrModel: null };
  if (fixturesEnabled()) return { ocrProvider: "fixture", ocrModel: "fixture" };
  return { ocrProvider: "mistral", ocrModel: ocrModel() };
}

function ocrModel(): string {
  const configured = serverEnv.MISTRAL_OCR_MODEL?.trim();
  if (configured) return configured;
  if (serverEnv.NODE_ENV !== "production") return "mistral-ocr-latest";
  throw new Error("MISTRAL_OCR_MODEL must be configured in production");
}

/**
 * The single return type both branches produce.
 *
 * Declared from the vendor client rather than imported, so a fixture response
 * and a real one are indistinguishable to callers — which is the point: no
 * call site should need to know which backend answered.
 */
type OcrResponse = Awaited<ReturnType<ReturnType<typeof mistralClient>["ocr"]["process"]>>;

export async function runOcrFromImageUrl(imageUrl: string): Promise<OcrResponse> {
  // T0.12: with fixtures enabled, OCR returns the synthetic document instead of
  // calling a vendor. Keeps the call site and the return shape identical.
  if (fixturesEnabled()) return fixtureOcrResult() as unknown as OcrResponse;

  const ocrResponse = await mistralClient().ocr.process({
    model: ocrModel(),
    document: {
      type: "image_url",
      imageUrl,
    },
  });

  return ocrResponse;
}

export async function runOcrFromPdfUrl(pdfUrl: string): Promise<OcrResponse> {
  if (fixturesEnabled()) return fixtureOcrResult() as unknown as OcrResponse;

  const uploadedPdf = await mistralClient().ocr.process({
    model: ocrModel(),
    document: {
      type: "document_url",
      documentUrl: pdfUrl,
    },
  });
  return uploadedPdf;
}

/**
 * P6 T2.10: OCR bytes the server fetched itself. The document goes to the
 * vendor's file store and the OCR call uses the vendor's own signed URL, so an
 * untrusted URL is never handed to the vendor to fetch.
 */
/** Raised when the OCR provider rejects a corrupt or unreadable file (HTTP 400/415/422). */
export class OcrUnreadableDocumentError extends Error {
  readonly code = "UNREADABLE_DOCUMENT";
  constructor(
    message = "This file could not be read. Try re-exporting it as a PDF or uploading a clear photo.",
  ) {
    super(message);
    this.name = "OcrUnreadableDocumentError";
  }
}

/** Raised when the OCR provider is out of budget/quota or temporarily unavailable (HTTP 402/429/503). */
export class OcrUnavailableError extends Error {
  readonly code = "OCR_UNAVAILABLE";
  constructor(
    message = "OCR for scanned PDFs and photos is temporarily unavailable. Born-digital PDFs with selectable text still work.",
  ) {
    super(message);
    this.name = "OcrUnavailableError";
  }
}

function rethrowIfUnreadableOcrError(error: unknown): never {
  // B02: one typed taxonomy for provider failures. The exported
  // classes stay the ingest-facing contract; unclassified failures
  // surface as typed ProviderErrors instead of raw SDK errors.
  const classified = classifyProviderError(error, "ocr");
  if (classified.kind === "unsupported-content" || classified.kind === "invalid-payload") {
    throw new OcrUnreadableDocumentError();
  }
  if (
    classified.kind === "rate-limited" ||
    classified.kind === "unavailable" ||
    classified.kind === "timeout"
  ) {
    throw new OcrUnavailableError();
  }
  throw classified;
}

export async function runOcrFromBytes(
  bytes: Uint8Array,
  kind: "pdf" | "image",
  fileName: string,
): Promise<OcrResponse> {
  if (fixturesEnabled()) return fixtureOcrResult() as unknown as OcrResponse;

  const client = mistralClient();
  let uploaded: Awaited<ReturnType<typeof client.files.upload>>;
  try {
    uploaded = await client.files.upload({
      file: { fileName, content: bytes },
      // The SDK default is fine-tune, which the API now rejects; OCR files
      // must be uploaded with the OCR purpose.
      purpose: "ocr",
    });
  } catch (error) {
    rethrowIfUnreadableOcrError(error);
  }
  try {
    const signed = await client.files.getSignedUrl({ fileId: uploaded.id });
    return await (kind === "pdf" ? runOcrFromPdfUrl(signed.url) : runOcrFromImageUrl(signed.url));
  } catch (error) {
    rethrowIfUnreadableOcrError(error);
  } finally {
    // Delete temporary OCR file from Mistral regardless of success or failure (N5/data minimization).
    await client.files.delete({ fileId: uploaded.id }).catch(() => {});
  }
}
