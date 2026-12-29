import { safeFetchDocument } from "@/lib/safe-fetch";
import { hasValidVisionImageMagic } from "@/lib/image-magic";

const MAX_LOGO_BYTES = 1_000_000;

/**
 * Fetch and return a saved organization logo through the same origin so
 * external hostnames never require relaxing the app CSP `img-src` policy.
 * Accepts only HTTPS public-IP PNG/JPEG/WebP images (never SVG).
 */
export async function proxyBrandLogo(logoUrl: string | undefined | null): Promise<Response> {
  if (!logoUrl) return new Response(null, { status: 404 });
  try {
    const doc = await safeFetchDocument(logoUrl, {
      limits: { maxBytes: MAX_LOGO_BYTES, timeoutMs: 5_000, maxRedirects: 2 },
    });
    const detectedMime = hasValidVisionImageMagic(doc.bytes);
    if (!detectedMime) {
      return new Response(null, { status: 415 });
    }
    return new Response(Buffer.from(doc.bytes), {
      status: 200,
      headers: {
        "Content-Type": detectedMime,
        "Content-Length": String(doc.bytes.byteLength),
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "sandbox",
        "Cache-Control": "private, no-store",
      },
    });
  } catch {
    return new Response(null, { status: 502 });
  }
}
