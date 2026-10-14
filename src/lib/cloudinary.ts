import { serverEnv } from "./env.ts";
import { fixtureDestroy, fixtureUpload, fixturesEnabled } from "./fixtures.ts";
import { v2 as cloudinarySdk } from "cloudinary";

// Configured on first use rather than at module scope: an import must not fail
// when configuration is incomplete, and the credentials must not be frozen into
// the module graph at build time.
let configured = false;

function ensureConfigured() {
  if (configured) return;
  const cloudName = serverEnv.CLOUDINARY_CLOUD_NAME;
  if (!cloudName) throw new Error("CLOUDINARY_CLOUD_NAME is not configured");
  cloudinarySdk.config({
    cloud_name: cloudName,
    api_key: serverEnv.CLOUDINARY_API_KEY,
    api_secret: serverEnv.CLOUDINARY_API_SECRET,
  });
  configured = true;
}

/**
 * T0.12 — the uploader the application actually calls.
 *
 * `cloudinary.uploader.upload(dataUri, options)` is the shape every call site
 * uses. With development fixtures enabled it writes to `.local-fixtures/` on
 * disk instead, so an uploaded document never reaches a vendor and can never
 * enter the repository. The returned object carries the same fields the ingest
 * route reads (`public_id`, `secure_url`, `bytes`), so nothing downstream
 * changes.
 */
/**
 * The fields every call site reads off an upload result. Declared once so both
 * backends return the same shape and callers stay typed.
 */
export interface UploadResult {
  public_id: string;
  secure_url: string;
  resource_type: string;
  format: string;
  bytes: number;
  created_at: string;
}

/**
 * Upload options accepted by both backends. Cloudinary's own options are wider;
 * the fixture only honours `folder` and ignores the rest, which is why the type
 * is declared here instead of reusing the SDK's.
 */
export interface UploadOptions {
  folder?: string;
  invalidate?: boolean;
  resource_type?: string;
  filename_override?: string;
  use_filename?: boolean;
  [key: string]: unknown;
}

export const uploader = {
  upload: async (dataUri: string, options?: UploadOptions): Promise<UploadResult> => {
    if (fixturesEnabled()) return fixtureUpload(dataUri, options ?? {});
    ensureConfigured();
    const result = await cloudinarySdk.uploader.upload(dataUri, options as never);
    return result as unknown as UploadResult;
  },
  destroy: async (
    publicId: string,
    options?: { invalidate?: boolean; resource_type?: string },
  ): Promise<{ result: string }> => {
    if (fixturesEnabled()) return fixtureDestroy(publicId);
    ensureConfigured();
    const result = await cloudinarySdk.uploader.destroy(publicId, options as never);
    return { result: (result as { result?: string }).result ?? "ok" };
  },
};

/**
 * Cloudinary SDK, configured on first property access.
 *
 * A proxy keeps call sites (`cloudinary.uploader.upload(...)`) unchanged while
 * deferring configuration out of module scope, so importing this module can
 * never fail on incomplete configuration and the credentials are never frozen
 * into the module graph at build time.
 */
export const cloudinary = new Proxy({} as typeof cloudinarySdk, {
  get(_target, property) {
    ensureConfigured();
    const value = Reflect.get(cloudinarySdk, property);
    return typeof value === "function" ? value.bind(cloudinarySdk) : value;
  },
});

export { ensureConfigured };
