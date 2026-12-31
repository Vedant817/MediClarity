// P7: in-house text extraction for born-digital PDFs.
//
// Most lab reports are generated as PDFs by the lab's system: they carry a
// real text layer, so paying a vision OCR vendor to re-read them is slower and
// lossier than reading the text that is already there. This module extracts
// that layer with pdf.js (the same library the tools already use), decides
// whether it is usable, and never throws: anything unreadable falls back to the
// OCR path.
//
// Research basis: the PDF text layer is the document's own encoding of its
// glyphs (ISO 32000); pdf.js is the reference open-source extractor (Mozilla,
// Apache-2.0). Scanned PDFs and photos have no text layer and stay on OCR.

import { getDocument, GlobalWorkerOptions } from "pdfjs-dist/legacy/build/pdf.mjs";
import { logger } from "./logger.ts";

/** One positioned text item (scale-1 viewport points, origin top-left). */
export type TextSpanItem = {
  str: string;
  page: number;
  x: number;
  y: number;
  w: number;
  h: number;
};

export type PageDisposition = {
  page: number;
  chars: number;
  /** "text" meets the per-page floor; "empty" needs OCR or an incomplete marker. */
  disposition: "text" | "empty";
};

export type TextLayerResult = {
  /** True when pdf.js refused the document as password-protected. */
  passwordProtected?: boolean;
  text: string;
  pages: number;
  /** Physical page count of the document, before any processing cap (R02). */
  totalPages: number;
  /** One disposition per processed page, in order (R02). */
  pageDispositions: PageDisposition[];
  charsPerPage: number;
  /**
   * True only when EVERY physical page carries a usable text layer.
   * Previously an average over capped pages, which let one dense page
   * mask an image-only page (R02).
   */
  usable: boolean;
  /** Positioned items for source-region lookup (born-digital only). */
  items: TextSpanItem[];
};

export type SourceSpan = {
  page: number;
  x: number;
  y: number;
  w: number;
  h: number;
  quote: string;
};

function spanNumbers(text: string): number[] {
  return (text.match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number);
}

/**
 * Locate a lab row's printed name + value among positioned text items.
 * Anchor = item sequence containing the printed name; value token must
 * appear in the following same-page window (rows are left-to-right).
 * Returns null when nothing matches - the UI then shows an explicit
 * "couldn't locate in source" state instead of guessing.
 */
export function findSourceSpan(
  items: TextSpanItem[],
  printedName: string,
  value: number,
): SourceSpan | null {
  const nameLower = printedName.toLowerCase();
  for (let i = 0; i < items.length; i += 1) {
    const anchor = items[i];
    let joined = anchor.str;
    let last = anchor;
    for (
      let j = i + 1;
      j < Math.min(items.length, i + 3) && items[j].page === anchor.page;
      j += 1
    ) {
      joined += ` ${items[j].str}`;
      last = items[j];
      if (joined.toLowerCase().includes(nameLower)) break;
    }
    if (!joined.toLowerCase().includes(nameLower)) continue;
    // Value window: next same-page items after the anchor sequence.
    const windowItems: TextSpanItem[] = [];
    for (let j = i; j < Math.min(items.length, i + 8) && items[j].page === anchor.page; j += 1) {
      windowItems.push(items[j]);
    }
    // Same-row requirement: the value must sit on the anchor's text row
    // (Tech recheck N2 - a sibling row's value must not false-locate).
    const rowTolerance = Math.max(...windowItems.map((it) => it.h)) * 1.5;
    const valueItem = windowItems.find(
      (it) =>
        Math.abs(it.y - anchor.y) <= rowTolerance &&
        spanNumbers(it.str).some(
          (n) => Math.abs(n - value) <= Math.max(0.05, Math.abs(value) * 0.01),
        ),
    );
    if (!valueItem) continue;
    return {
      page: anchor.page,
      x: anchor.x,
      y: anchor.y,
      w: Math.max(last.w, valueItem.x + valueItem.w - anchor.x),
      h: Math.max(anchor.h, valueItem.h),
      quote: windowItems
        .slice(0, windowItems.indexOf(valueItem) + 1)
        .map((it) => it.str)
        .join(" ")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 200),
    };
  }
  return null;
}

/** A page with fewer characters than this is probably a scan with a stub layer. */
export const MIN_CHARS_PER_PAGE = 120;
export const MAX_PAGES = 50;

export async function extractPdfTextLayer(
  bytes: Uint8Array,
  options: { maxPages?: number; minCharsPerPage?: number } = {},
): Promise<TextLayerResult> {
  const empty: TextLayerResult = {
    text: "",
    pages: 0,
    totalPages: 0,
    pageDispositions: [],
    charsPerPage: 0,
    usable: false,
    items: [],
  };
  const minChars = options.minCharsPerPage ?? MIN_CHARS_PER_PAGE;
  if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0) return empty;

  // Server-side: point pdf.js at its worker file on disk. Without this
  // the fake-worker fallback fails inside the Next webpack bundle
  // ("Setting up fake worker failed") and every born-digital PDF
  // silently degraded to the OCR path (measured via TTFV bench).
  if (typeof window === "undefined") {
    // Bare specifier: dynamic import() resolves it from node_modules
    // regardless of the bundler chunk's own location (the default
    // resolution lands in .next/server/vendor-chunks and fails).
    GlobalWorkerOptions.workerSrc = "pdfjs-dist/legacy/build/pdf.worker.mjs";
  }

  const task = getDocument({
    // pdf.js rejects Buffer instances on some builds; normalize to a plain
    // Uint8Array copy so every caller (ingest reads Buffer) is safe.
    data: new Uint8Array(bytes),
    useSystemFonts: true,
    disableFontFace: true,
  });
  try {
    const document = await task.promise;
    const totalPages = document.numPages;
    const pages = Math.min(totalPages, options.maxPages ?? MAX_PAGES);
    const parts: string[] = [];
    const items: TextSpanItem[] = [];
    const pageDispositions: PageDisposition[] = [];
    for (let pageNumber = 1; pageNumber <= pages; pageNumber += 1) {
      const page = await document.getPage(pageNumber);
      const content = await page.getTextContent();
      const viewport = page.getViewport({ scale: 1 });
      for (const item of content.items) {
        if (!("str" in item) || !item.str) continue;
        const [vx, vy] = viewport.convertToViewportPoint(item.transform[4], item.transform[5]);
        items.push({
          str: item.str,
          page: pageNumber,
          x: vx,
          y: vy,
          w: item.width,
          h: item.height || Math.abs(item.transform[3]) || 10,
        });
        if (items.length >= 5000) break;
      }
      const text = content.items
        .map((item) => ("str" in item ? item.str : ""))
        .join(" ")
        .replace(/[ \t]+/g, " ")
        .trim();
      pageDispositions.push({
        page: pageNumber,
        chars: text.length,
        disposition: text.length >= minChars ? "text" : "empty",
      });
      if (text) parts.push(text);
      if (items.length >= 5000) break;
    }
    const text = parts.join("\n\n").trim();
    const charsPerPage = pages > 0 ? text.length / pages : 0;
    return {
      text,
      pages,
      totalPages,
      pageDispositions,
      charsPerPage,
      // R02: usable only when every physical page was processed and
      // carries text — pages past the cap or image-only pages make
      // the layer incomplete, never silently "usable".
      usable:
        totalPages > 0 &&
        pages === totalPages &&
        pageDispositions.length === totalPages &&
        pageDispositions.every((d) => d.disposition === "text"),
      items,
    };
  } catch (err) {
    // Encrypted, malformed or unsupported: the OCR path handles it -
    // except password-protected PDFs, which OCR cannot open either and
    // which need an explicit user-facing remedy (Goal 5/7 upload UX).
    if (err instanceof Error && err.name === "PasswordException") {
      return { ...empty, passwordProtected: true };
    }
    logger.warn(
      {
        errName: err instanceof Error ? err.name : "unknown",
        errMessage: err instanceof Error ? err.message.slice(0, 160) : "unknown",
      },
      "pdf text layer extraction failed; falling back to OCR",
    );
    return empty;
  } finally {
    await task.destroy().catch(() => {});
  }
}
