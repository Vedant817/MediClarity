// T3.10 — Routing + data-residency policy for OCR providers (ADR-0036).
//
// Pure functions over injected values: no environment reads, no I/O. The
// per-tenant `selfHostedOnly` toggle and the PHI rule live here so every
// provider (and the hybrid router) enforces them identically.

import { OcrError } from "./types.ts";
import type { OcrOptions, OcrProvider, OcrProviderId } from "./types.ts";

/** Provider ids that run on infrastructure we control (never send PHI to a vendor). */
export const SELF_HOSTED_PROVIDER_IDS: readonly OcrProviderId[] = [
  "pdf-text",
  "docling",
  "paddleocr",
  "vlm",
  "fixture",
];

export function isSelfHostedProviderId(id: OcrProviderId): boolean {
  return SELF_HOSTED_PROVIDER_IDS.includes(id);
}

/**
 * Refuse a provider the data-residency policy forbids:
 * - `selfHostedOnly: true` refuses every non-self-hosted provider.
 * - `dataClass: "phi"` refuses every non-self-hosted provider (including the
 *   transitional vendor `mistral`) unless the caller explicitly allowlisted
 *   that provider id in `allowedNonSelfHostedProviders`.
 */
export function assertOcrProviderAllowed(provider: OcrProvider, opts?: OcrOptions): void {
  if (provider.selfHosted) return;
  if (opts?.selfHostedOnly) {
    throw new OcrError(
      "PROVIDER_NOT_ALLOWED",
      `OCR provider "${provider.id}" is not self-hosted and selfHostedOnly is enabled`,
    );
  }
  if (opts?.dataClass === "phi") {
    const allowed = opts.allowedNonSelfHostedProviders ?? [];
    if (!allowed.includes(provider.id)) {
      throw new OcrError(
        "PROVIDER_NOT_ALLOWED",
        `OCR provider "${provider.id}" is not self-hosted and is not allowlisted for PHI data`,
      );
    }
  }
}

export interface SelectOcrModalityOptions {
  /** Configured open (self-hosted) OCR engine for scans/photos. */
  openOcrProvider?: OcrProviderId;
  /** Transitional fallback (e.g. `"mistral"`) when no open engine is configured. */
  fallbackProvider?: OcrProviderId;
}

/**
 * Pick the provider id for an input:
 * - born-digital PDF (`application/pdf` with a usable text layer) → `"pdf-text"`.
 * - scanned PDF or photo (`image/*`) → the configured open OCR provider, or
 *   the transitional fallback when none is configured. Defaults to
 *   `"docling"` (the scaffolded self-hosted microservice, ADR-0036).
 * - anything else → same fallback chain (the hybrid only consults the text
 *   layer for PDFs; other inputs always OCR).
 */
export function selectOcrModality(
  mime: string,
  hasTextLayer: boolean,
  opts?: SelectOcrModalityOptions,
): OcrProviderId {
  const fallback = opts?.openOcrProvider ?? opts?.fallbackProvider ?? "docling";
  if (mime === "application/pdf" && hasTextLayer) return "pdf-text";
  return fallback;
}
