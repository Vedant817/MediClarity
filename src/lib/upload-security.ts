import sharp from "sharp";
import { serverEnv } from "./env.ts";
export const MAX_REPORT_BYTES = 15 * 1024 * 1024;
export const MAX_UPLOAD_BODY_BYTES = MAX_REPORT_BYTES + 1024 * 1024;

export const allowedMimeTypes = new Set([
  "application/pdf",
  "image/jpeg",
  "image/png",
  "image/webp",
  // iPhone photos default to HEIC; accepted and transcoded to JPEG by
  // stripImageMetadata before storage (Goal 5/7 upload edge cases).
  "image/heic",
  "image/heif",
]);

function hasPrefix(bytes: Uint8Array, prefix: number[]): boolean {
  return prefix.every((value, index) => bytes[index] === value);
}

function hasValidMagicBytes(bytes: Uint8Array, mimeType: string): boolean {
  if (mimeType === "application/pdf") {
    return hasPrefix(bytes, [0x25, 0x50, 0x44, 0x46, 0x2d]);
  }
  if (mimeType === "image/jpeg") {
    return hasPrefix(bytes, [0xff, 0xd8, 0xff]);
  }
  if (mimeType === "image/png") {
    return hasPrefix(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  }
  if (mimeType === "image/webp") {
    return (
      hasPrefix(bytes, [0x52, 0x49, 0x46, 0x46]) &&
      bytes[8] === 0x57 &&
      bytes[9] === 0x45 &&
      bytes[10] === 0x42 &&
      bytes[11] === 0x50
    );
  }
  if (mimeType === "image/heic" || mimeType === "image/heif") {
    // ISO-BMFF: size(4) "ftyp" brand(4). HEIC-family brands + mif1.
    const brand = String.fromCharCode(...bytes.slice(8, 12));
    return (
      hasPrefix(bytes.slice(4, 8), [0x66, 0x74, 0x79, 0x70]) &&
      ["heic", "heix", "heim", "heis", "hevm", "hevs", "mif1", "mif2", "msf1"].includes(brand)
    );
  }
  return false;
}

export async function validateReportFile(file: File): Promise<Uint8Array> {
  if (!allowedMimeTypes.has(file.type)) {
    throw new Error("Only PDF, JPEG, PNG, WebP, HEIC or HEIF reports are supported");
  }
  if (file.size <= 0 || file.size > MAX_REPORT_BYTES) {
    throw new Error("Report must be between 1 byte and 15 MB");
  }

  const bytes = new Uint8Array(await file.arrayBuffer());
  if (!hasValidMagicBytes(bytes, file.type)) {
    throw new Error("File contents do not match the declared report type");
  }
  return bytes;
}

/**
 * Re-encode an image without metadata (EXIF/GPS/XMP/comment segments).
 * Phone photos of lab reports routinely carry GPS coordinates and device
 * identifiers in EXIF; stored originals must not leak them into share
 * links, doctor packets, or storage listings. Sharp strips metadata
 * unless withMetadata() is requested. PDFs pass through unchanged
 * (their metadata surface is the producer dictionary, handled by the
 * inert-parser posture measured in benchmark-malicious).
 * Fails closed: a decode error throws rather than storing unstripped bytes.
 */
export class HeicDecodeUnavailableError extends Error {
  readonly code = "HEIC_DECODE_UNAVAILABLE";
  constructor() {
    super(
      "This HEIC photo couldn't be converted on the server. Please convert it to JPG or PNG " +
        "(iPhone: Settings > Camera > Formats > Most Compatible) and upload again.",
    );
    this.name = "HeicDecodeUnavailableError";
  }
}

export async function stripImageMetadata(bytes: Uint8Array, mimeType: string): Promise<Uint8Array> {
  if (mimeType === "application/pdf") return bytes;
  const image = sharp(Buffer.from(bytes), {
    limitInputPixels: 40_000_000,
    pages: 1,
    sequentialRead: true,
  }).rotate();
  try {
    const encoded =
      mimeType === "image/png"
        ? await image.png().toBuffer()
        : mimeType === "image/webp"
          ? await image.webp({ quality: 92 }).toBuffer()
          : await image.jpeg({ quality: 92 }).toBuffer();
    return new Uint8Array(encoded);
  } catch (err) {
    // Bundled sharp builds lack libde265: HEIC pixel decode fails with a
    // plugin error. Surface a coded, actionable failure (422 at the
    // route) instead of an opaque 500 (Clinical delta-goal5a F1).
    if (mimeType === "image/heic" || mimeType === "image/heif") {
      throw new HeicDecodeUnavailableError();
    }
    throw err;
  }
}

export function safeUploadFileName(name: string): string {
  const baseName = name.replace(/^.*[\\/]/, "").replace(/[^a-zA-Z0-9._-]/g, "-");
  return baseName.slice(0, 120) || "medical-report";
}

export function assertOwnedCloudinaryDocumentUrl(value: unknown): URL {
  if (typeof value !== "string" || value.length === 0 || value.length > 2048) {
    throw new Error("Document URL is required");
  }

  const url = new URL(value);
  if (
    url.protocol !== "https:" ||
    url.hostname !== "res.cloudinary.com" ||
    url.username ||
    url.password ||
    url.port
  ) {
    throw new Error("Document URL must be a MediClarity Cloudinary HTTPS URL");
  }

  const cloudName = serverEnv.CLOUDINARY_CLOUD_NAME;
  if (!cloudName) {
    throw new Error("Cloudinary is not configured");
  }
  const firstPathSegment = url.pathname.split("/").filter(Boolean)[0];
  if (firstPathSegment !== cloudName) {
    throw new Error("Document URL is not owned by this MediClarity deployment");
  }

  return url;
}
