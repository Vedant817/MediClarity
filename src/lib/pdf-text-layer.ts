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

import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";

export type TextLayerResult = {
  /** True when pdf.js refused the document as password-protected. */
  passwordProtected?: boolean;
  text: string;
  pages: number;
  charsPerPage: number;
  /** True when the layer is substantial enough to replace OCR. */
  usable: boolean;
};

/** A page with fewer characters than this is probably a scan with a stub layer. */
export const MIN_CHARS_PER_PAGE = 120;
export const MAX_PAGES = 50;

export async function extractPdfTextLayer(
  bytes: Uint8Array,
  options: { maxPages?: number; minCharsPerPage?: number } = {},
): Promise<TextLayerResult> {
  const empty: TextLayerResult = { text: "", pages: 0, charsPerPage: 0, usable: false };
  if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0) return empty;

  const task = getDocument({
    // pdf.js rejects Buffer instances on some builds; normalize to a plain
    // Uint8Array copy so every caller (ingest reads Buffer) is safe.
    data: new Uint8Array(bytes),
    useSystemFonts: true,
    disableFontFace: true,
  });
  try {
    const document = await task.promise;
    const pages = Math.min(document.numPages, options.maxPages ?? MAX_PAGES);
    const parts: string[] = [];
    for (let pageNumber = 1; pageNumber <= pages; pageNumber += 1) {
      const page = await document.getPage(pageNumber);
      const content = await page.getTextContent();
      const text = content.items
        .map((item) => ("str" in item ? item.str : ""))
        .join(" ")
        .replace(/[ \t]+/g, " ")
        .trim();
      if (text) parts.push(text);
    }
    const text = parts.join("\n\n").trim();
    const charsPerPage = pages > 0 ? text.length / pages : 0;
    return {
      text,
      pages,
      charsPerPage,
      usable: charsPerPage >= (options.minCharsPerPage ?? MIN_CHARS_PER_PAGE),
    };
  } catch (err) {
    // Encrypted, malformed or unsupported: the OCR path handles it -
    // except password-protected PDFs, which OCR cannot open either and
    // which need an explicit user-facing remedy (Goal 5/7 upload UX).
    if (err instanceof Error && err.name === "PasswordException") {
      return { ...empty, passwordProtected: true };
    }
    return empty;
  } finally {
    await task.destroy().catch(() => {});
  }
}
