// T3.10 — Public entry point for the open OCR provider interface (ADR-0036).

export {
  DEFAULT_OCR_TIMEOUT_MS,
  DoclingOcrProvider,
  HybridOcrProvider,
  PaddleOcrProvider,
  VLM_OCR_PROMPT,
  VlmOcrProvider,
} from "./http-providers.ts";
export type {
  HttpOcrProviderOptions,
  HybridOcrProviderOptions,
  VlmOcrProviderOptions,
} from "./http-providers.ts";
export {
  SELF_HOSTED_PROVIDER_IDS,
  assertOcrProviderAllowed,
  isSelfHostedProviderId,
  selectOcrModality,
} from "./policy.ts";
export type { SelectOcrModalityOptions } from "./policy.ts";
export { OcrError } from "./types.ts";
export type {
  OcrBlock,
  OcrDataClass,
  OcrErrorCode,
  OcrOptions,
  OcrPage,
  OcrProvider,
  OcrProviderId,
  OcrResult,
  PdfTextExtractor,
  PdfTextLayerLike,
} from "./types.ts";
