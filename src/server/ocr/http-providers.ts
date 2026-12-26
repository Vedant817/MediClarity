// T3.10 — HTTP OCR providers + hybrid router (see ADR-0036).
//
// Config is injected via constructors (base URL, model, timeout, fetch):
// this module never reads the ambient environment. Every failure path throws
// an `OcrError` with a static message — request bytes, response bodies, and
// credentials never appear in an error, so errors are safe to log (no PHI).

import { assertOcrProviderAllowed } from "./policy.ts";
import { OcrError } from "./types.ts";
import type {
  OcrBlock,
  OcrOptions,
  OcrPage,
  OcrProvider,
  OcrProviderId,
  OcrResult,
  PdfTextExtractor,
  PdfTextLayerLike,
} from "./types.ts";

export const DEFAULT_OCR_TIMEOUT_MS = 30_000;

/** Conservative, non-diagnostic transcription prompt for the VLM provider. */
export const VLM_OCR_PROMPT =
  "Transcribe this lab report page verbatim to markdown. Preserve tables, units, and printed reference ranges exactly. Do not diagnose, interpret, or invent missing values.";

export interface HttpOcrProviderOptions {
  /** Self-hosted service origin, e.g. `http://ocr-docling:8001`. */
  baseUrl: string;
  model?: string;
  timeoutMs?: number;
  /** Optional bearer token for a gateway in front of the service. Never logged. */
  apiKey?: string;
  fetchImpl?: typeof fetch;
}

export interface VlmOcrProviderOptions extends HttpOcrProviderOptions {
  /** OpenAI-compatible model id served by the vLLM vision endpoint. */
  model: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function invalidResponse(label: string): OcrError {
  return new OcrError("INVALID_RESPONSE", `${label} OCR provider returned a malformed response`);
}

function normalizeBaseUrl(raw: string, label: string): string {
  const trimmed = typeof raw === "string" ? raw.trim().replace(/\/+$/, "") : "";
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new OcrError("INVALID_CONFIG", `${label} OCR provider baseUrl is not a valid URL`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new OcrError("INVALID_CONFIG", `${label} OCR provider baseUrl must use http or https`);
  }
  return trimmed;
}

/** `/v1/ocr` endpoint; tolerates a baseUrl that already ends in `/v1`. */
function serviceOcrEndpoint(baseUrl: string): string {
  return baseUrl.endsWith("/v1") ? `${baseUrl}/ocr` : `${baseUrl}/v1/ocr`;
}

/** `/v1/chat/completions` endpoint; tolerates a baseUrl ending in `/v1`. */
function vlmEndpoint(baseUrl: string): string {
  return baseUrl.endsWith("/v1") ? `${baseUrl}/chat/completions` : `${baseUrl}/v1/chat/completions`;
}

function assertRecognizeInput(bytes: Uint8Array, mime: string): string {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0) {
    throw new OcrError("INVALID_INPUT", "OCR input must be a non-empty Uint8Array");
  }
  const normalizedMime = typeof mime === "string" ? mime.trim().toLowerCase() : "";
  if (!normalizedMime) {
    throw new OcrError("INVALID_INPUT", "OCR input mime type is required");
  }
  return normalizedMime;
}

function resolveTimeoutMs(configured: number | undefined, opts?: OcrOptions): number {
  const timeoutMs = opts?.timeoutMs ?? configured ?? DEFAULT_OCR_TIMEOUT_MS;
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new OcrError("INVALID_CONFIG", "OCR timeoutMs must be a positive number");
  }
  return timeoutMs;
}

function requestSignal(opts: OcrOptions | undefined, timeoutMs: number): AbortSignal {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  if (!opts?.signal) return timeoutSignal;
  const anyFn = (AbortSignal as { any?: (signals: AbortSignal[]) => AbortSignal }).any;
  if (typeof anyFn === "function") {
    try {
      return anyFn([opts.signal, timeoutSignal]);
    } catch {
      return timeoutSignal;
    }
  }
  return timeoutSignal;
}

function isAbortError(err: unknown): boolean {
  return err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
}

function parseOptionalStringArray(value: unknown, label: string): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || !value.every((item) => typeof item === "string")) {
    throw invalidResponse(label);
  }
  return value as string[];
}

function parseBlocks(value: unknown, label: string): OcrBlock[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) throw invalidResponse(label);
  return value.map((item): OcrBlock => {
    if (!isRecord(item)) throw invalidResponse(label);
    const bbox = item.bbox;
    if (
      !Array.isArray(bbox) ||
      bbox.length !== 4 ||
      !bbox.every((n) => typeof n === "number" && Number.isFinite(n))
    ) {
      throw invalidResponse(label);
    }
    if (typeof item.text !== "string") throw invalidResponse(label);
    if (
      item.confidence !== undefined &&
      (typeof item.confidence !== "number" ||
        !Number.isFinite(item.confidence) ||
        item.confidence < 0 ||
        item.confidence > 1)
    ) {
      throw invalidResponse(label);
    }
    const block: OcrBlock = {
      bbox: [bbox[0] as number, bbox[1] as number, bbox[2] as number, bbox[3] as number],
      text: item.text,
    };
    if (typeof item.confidence === "number") block.confidence = item.confidence;
    return block;
  });
}

/**
 * Strict (zod-free) validation of a `{ pages: [...] }` OCR response.
 * `text` defaults to `markdown` when a service only returns markdown.
 */
function parsePages(value: unknown, label: string): OcrPage[] {
  if (!Array.isArray(value) || value.length === 0) throw invalidResponse(label);
  return value.map((item): OcrPage => {
    if (!isRecord(item)) throw invalidResponse(label);
    const pageNumber = item.pageNumber ?? item.page_number;
    if (typeof pageNumber !== "number" || !Number.isInteger(pageNumber) || pageNumber < 1) {
      throw invalidResponse(label);
    }
    if (typeof item.markdown !== "string") throw invalidResponse(label);
    if (item.text !== undefined && typeof item.text !== "string") throw invalidResponse(label);
    const page: OcrPage = {
      pageNumber,
      markdown: item.markdown,
      text: typeof item.text === "string" ? item.text : item.markdown,
    };
    const blocks = parseBlocks(item.blocks, label);
    if (blocks !== undefined) page.blocks = blocks;
    const tables = parseOptionalStringArray(item.tables, label);
    if (tables !== undefined) page.tables = tables;
    return page;
  });
}

function parseResponseModel(value: unknown, fallback: string): string {
  return typeof value === "string" && value.trim().length > 0 ? value : fallback;
}

function encodeBase64(bytes: Uint8Array): string {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64");
}

abstract class BaseHttpOcrProvider implements OcrProvider {
  abstract readonly id: OcrProviderId;
  readonly selfHosted = true as const;
  abstract recognize(bytes: Uint8Array, mime: string, opts?: OcrOptions): Promise<OcrResult>;
  protected readonly baseUrl: string;
  protected readonly configuredModel: string;
  protected readonly timeoutMs?: number;
  protected readonly apiKey?: string;
  protected readonly fetchImpl: typeof fetch;
  private readonly label: string;
  protected constructor(label: string, options: HttpOcrProviderOptions, defaultModel: string) {
    this.label = label;
    this.baseUrl = normalizeBaseUrl(options.baseUrl, label);
    this.configuredModel = options.model?.trim() ? options.model.trim() : defaultModel;
    this.timeoutMs = options.timeoutMs;
    this.apiKey = options.apiKey?.trim() ? options.apiKey.trim() : undefined;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  protected async postJson(
    url: string,
    body: Record<string, unknown>,
    opts?: OcrOptions,
  ): Promise<unknown> {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (this.apiKey) headers.Authorization = `Bearer ${this.apiKey}`;
    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        redirect: "error",
        signal: requestSignal(opts, resolveTimeoutMs(this.timeoutMs, opts)),
      });
    } catch (err) {
      if (isAbortError(err)) {
        throw new OcrError(
          "PROVIDER_TIMEOUT",
          `${this.label} OCR provider request timed out or was aborted`,
        );
      }
      throw new OcrError(
        "PROVIDER_UNAVAILABLE",
        `${this.label} OCR provider request failed or timed out`,
      );
    }
    if (!response.ok) {
      // Status only: the body may echo request bytes and must never surface.
      throw new OcrError(
        "PROVIDER_ERROR",
        `${this.label} OCR provider returned HTTP ${response.status}`,
      );
    }
    try {
      return (await response.json()) as unknown;
    } catch {
      throw invalidResponse(this.label);
    }
  }
}

/**
 * Self-hosted Docling microservice (`services/ocr-docling`, ADR-0036).
 * POSTs JSON `{ bytes_base64, mime }` to `/v1/ocr`.
 */
export class DoclingOcrProvider extends BaseHttpOcrProvider {
  readonly id: OcrProviderId = "docling";

  constructor(options: HttpOcrProviderOptions) {
    super("Docling", options, "docling");
  }

  async recognize(bytes: Uint8Array, mime: string, opts?: OcrOptions): Promise<OcrResult> {
    const normalizedMime = assertRecognizeInput(bytes, mime);
    const started = performance.now();
    const json = await this.postJson(
      serviceOcrEndpoint(this.baseUrl),
      { bytes_base64: encodeBase64(bytes), mime: normalizedMime },
      opts,
    );
    if (!isRecord(json)) throw invalidResponse("Docling");
    return {
      pages: parsePages(json.pages, "Docling"),
      provider: "docling",
      model: parseResponseModel(json.model, this.configuredModel),
      latencyMs: Math.round(performance.now() - started),
    };
  }
}

/**
 * Self-hosted PaddleOCR microservice. POSTs JSON `{ bytes_base64, mime }` to
 * `/v1/ocr`; the response carries pages with bounding boxes and optional
 * per-block confidences.
 */
export class PaddleOcrProvider extends BaseHttpOcrProvider {
  readonly id: OcrProviderId = "paddleocr";

  constructor(options: HttpOcrProviderOptions) {
    super("PaddleOCR", options, "paddleocr");
  }

  async recognize(bytes: Uint8Array, mime: string, opts?: OcrOptions): Promise<OcrResult> {
    const normalizedMime = assertRecognizeInput(bytes, mime);
    const started = performance.now();
    const json = await this.postJson(
      serviceOcrEndpoint(this.baseUrl),
      { bytes_base64: encodeBase64(bytes), mime: normalizedMime },
      opts,
    );
    if (!isRecord(json)) throw invalidResponse("PaddleOCR");
    return {
      pages: parsePages(json.pages, "PaddleOCR"),
      provider: "paddleocr",
      model: parseResponseModel(json.model, this.configuredModel),
      latencyMs: Math.round(performance.now() - started),
    };
  }
}

/**
 * OpenAI-compatible vLLM vision endpoint (`/v1/chat/completions`) used as a
 * transcriber with a conservative non-diagnostic prompt. The deployment is
 * self-hosted by construction here (the base URL is injected); whatever
 * model is served, its output is treated as untrusted transcription text.
 */
export class VlmOcrProvider extends BaseHttpOcrProvider {
  readonly id: OcrProviderId = "vlm";

  constructor(options: VlmOcrProviderOptions) {
    if (!options.model?.trim()) {
      throw new OcrError("INVALID_CONFIG", "VlmOcrProvider requires a model id");
    }
    super("VLM", options, options.model.trim());
  }

  async recognize(bytes: Uint8Array, mime: string, opts?: OcrOptions): Promise<OcrResult> {
    const normalizedMime = assertRecognizeInput(bytes, mime);
    const started = performance.now();
    const json = await this.postJson(
      vlmEndpoint(this.baseUrl),
      {
        model: this.configuredModel,
        temperature: 0,
        messages: [
          {
            role: "user",
            content: [
              { type: "text", text: VLM_OCR_PROMPT },
              {
                type: "image_url",
                image_url: {
                  url: `data:${normalizedMime};base64,${encodeBase64(bytes)}`,
                },
              },
            ],
          },
        ],
      },
      opts,
    );
    if (!isRecord(json)) throw invalidResponse("VLM");
    const choices = json.choices;
    if (!Array.isArray(choices) || choices.length === 0 || !isRecord(choices[0])) {
      throw invalidResponse("VLM");
    }
    const message = (choices[0] as Record<string, unknown>).message;
    if (!isRecord(message)) throw invalidResponse("VLM");
    const content = message.content;
    let markdown: string;
    if (typeof content === "string") {
      markdown = content;
    } else if (Array.isArray(content)) {
      const parts: string[] = [];
      for (const part of content) {
        if (!isRecord(part) || typeof part.text !== "string") throw invalidResponse("VLM");
        parts.push(part.text);
      }
      markdown = parts.join("\n");
    } else {
      throw invalidResponse("VLM");
    }
    return {
      pages: [{ pageNumber: 1, markdown, text: markdown }],
      provider: "vlm",
      model: parseResponseModel(json.model, this.configuredModel),
      latencyMs: Math.round(performance.now() - started),
    };
  }
}

export interface HybridOcrProviderOptions {
  /** Injected pdf.js text-layer extractor (see `src/lib/pdf-text-layer.ts`). */
  pdfTextExtractor: PdfTextExtractor;
  /** OCR engine for scanned PDFs and photos. */
  fallbackProvider: OcrProvider;
  /**
   * Provider id this composite reports. Defaults to the fallback's id (the
   * hybrid's external identity is its OCR engine; the text-layer branch
   * rewrites `result.provider` to `"pdf-text"`).
   */
  id?: OcrProviderId;
}

function pagesFromTextLayer(layer: PdfTextLayerLike): OcrPage[] {
  if (layer.items && layer.items.length > 0) {
    const byPage = new Map<number, string[]>();
    for (const item of layer.items) {
      const parts = byPage.get(item.page) ?? [];
      if (item.str) parts.push(item.str);
      byPage.set(item.page, parts);
    }
    return [...byPage.entries()]
      .sort(([a], [b]) => a - b)
      .filter(([, parts]) => parts.length > 0)
      .map(([pageNumber, parts]) => {
        const text = parts
          .join(" ")
          .replace(/[ \t]+/g, " ")
          .trim();
        return { pageNumber, markdown: text, text };
      });
  }
  return layer.text
    .split(/\n{2,}/)
    .map((chunk) => chunk.trim())
    .filter((chunk) => chunk.length > 0)
    .map((text, index) => ({ pageNumber: index + 1, markdown: text, text }));
}

/**
 * Hybrid router: born-digital PDFs are answered from their embedded text
 * layer (injected `pdfTextExtractor`, zero external calls); everything
 * else delegates to the configured OCR provider after the residency policy
 * (`assertOcrProviderAllowed`) passes. A throwing/unusable extractor never
 * fails the request — it falls through to OCR, mirroring
 * `extractPdfTextLayer`'s never-throws contract.
 */
export class HybridOcrProvider implements OcrProvider {
  readonly id: OcrProviderId;
  readonly selfHosted = true as const;
  private readonly pdfTextExtractor: PdfTextExtractor;
  private readonly fallbackProvider: OcrProvider;

  constructor(options: HybridOcrProviderOptions) {
    if (typeof options.pdfTextExtractor !== "function") {
      throw new OcrError("INVALID_CONFIG", "HybridOcrProvider requires a pdfTextExtractor");
    }
    if (!options.fallbackProvider || typeof options.fallbackProvider.recognize !== "function") {
      throw new OcrError("INVALID_CONFIG", "HybridOcrProvider requires a fallbackProvider");
    }
    this.pdfTextExtractor = options.pdfTextExtractor;
    this.fallbackProvider = options.fallbackProvider;
    this.id = options.id ?? options.fallbackProvider.id;
  }

  async recognize(bytes: Uint8Array, mime: string, opts?: OcrOptions): Promise<OcrResult> {
    const normalizedMime = assertRecognizeInput(bytes, mime);
    const started = performance.now();

    if (normalizedMime === "application/pdf") {
      let layer: PdfTextLayerLike | undefined;
      try {
        layer = await this.pdfTextExtractor(bytes);
      } catch {
        layer = undefined;
      }
      if (layer?.usable && layer.text.trim().length > 0) {
        const pages = pagesFromTextLayer(layer);
        if (pages.length > 0) {
          return {
            pages,
            provider: "pdf-text",
            model: "pdf-text-layer",
            latencyMs: Math.round(performance.now() - started),
            textLayerUsed: true,
          };
        }
      }
    }

    assertOcrProviderAllowed(this.fallbackProvider, opts);
    let result: OcrResult;
    try {
      result = await this.fallbackProvider.recognize(bytes, normalizedMime, opts);
    } catch (err) {
      if (err instanceof OcrError) throw err;
      throw new OcrError("PROVIDER_ERROR", "Fallback OCR provider failed");
    }
    return {
      ...result,
      latencyMs: Math.round(performance.now() - started),
      textLayerUsed: false,
    };
  }
}
