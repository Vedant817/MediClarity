import { serverEnv } from "./env.ts";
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
