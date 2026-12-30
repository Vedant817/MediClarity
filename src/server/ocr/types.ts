// T3.10 — Open OCR provider interface (see ADR-0036).
//
// One return shape for every backend (born-digital text layer, vendor OCR,
// self-hosted Docling / PaddleOCR / VLM), so no call site needs to know which
// engine answered. `src/lib/ocr.ts` (Mistral, transitional) and
// `src/lib/pdf-text-layer.ts` (pdf.js text layer) stay untouched; this module
// aligns with them: `ocrSettings()` ids "pdf-text" | "mistral" | "fixture"
// appear verbatim in `OcrProviderId`, and the hybrid's text-layer branch
// consumes the same structural shape `extractPdfTextLayer` returns
// (`text` / `pages` / `usable` / positioned `items`).

/** One positioned text block on a page. `bbox` is [x0, y0, x1, y1]. */
export interface OcrBlock {
  bbox: [number, number, number, number];
  text: string;
  confidence?: number;
}

export interface OcrPage {
  pageNumber: number;
  markdown: string;
  text: string;
  blocks?: OcrBlock[];
  tables?: string[];
}

export type OcrProviderId = "pdf-text" | "mistral" | "docling" | "paddleocr" | "vlm" | "fixture";

export type OcrDataClass = "phi" | "synthetic" | "public";

export interface OcrResult {
  pages: OcrPage[];
  provider: OcrProviderId;
  model: string;
  latencyMs: number;
  /** True only when the born-digital text layer answered (no OCR call made). */
  textLayerUsed?: boolean;
}

export interface OcrOptions {
  /** Per-tenant toggle: refuse every non-self-hosted provider. */
  selfHostedOnly?: boolean;
  /** PHI must never reach a non-self-hosted vendor unless explicitly allowed. */
  dataClass?: OcrDataClass;
  /**
   * Non-self-hosted provider ids explicitly allowed for PHI. Empty by
   * default: `mistral` in particular is refused for `dataClass: "phi"`.
   */
  allowedNonSelfHostedProviders?: readonly OcrProviderId[];
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface OcrProvider {
  readonly id: OcrProviderId;
  /** True when document bytes never leave infrastructure we control. */
  readonly selfHosted: boolean;
  recognize(bytes: Uint8Array, mime: string, opts?: OcrOptions): Promise<OcrResult>;
}

export type OcrErrorCode =
  | "INVALID_CONFIG"
  | "INVALID_INPUT"
  | "INVALID_RESPONSE"
  | "PROVIDER_ERROR"
  | "PROVIDER_NOT_ALLOWED"
  | "PROVIDER_TIMEOUT"
  | "PROVIDER_UNAVAILABLE";

/**
 * Coded OCR error. Messages are static strings (plus an HTTP status): document
 * bytes, OCR text, response bodies, and credentials are never interpolated,
 * so an error can be logged or shown without leaking PHI.
 */
export class OcrError extends Error {
  readonly code: OcrErrorCode;

  constructor(code: OcrErrorCode, message: string) {
    super(message);
    this.name = "OcrError";
    this.code = code;
  }
}

/** Structural subset of `TextLayerResult` (`src/lib/pdf-text-layer.ts`). */
export interface PdfTextLayerLike {
  text: string;
  pages: number;
  usable: boolean;
  items?: Array<{ str: string; page: number }>;
}

export type PdfTextExtractor = (bytes: Uint8Array) => Promise<PdfTextLayerLike>;
