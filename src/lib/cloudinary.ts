import { serverEnv } from "./env.ts";
import { fixtureDestroy, fixtureUpload, fixturesEnabled } from "./fixtures.ts";
import { v2 as cloudinarySdk } from "cloudinary";

export const MAX_SIGNED_URL_TTL_SECONDS = 300;
export const DEFAULT_SIGNED_URL_TTL_SECONDS = 300;

export interface CloudinarySdkLike {
  config: (options: { cloud_name: string; api_key?: string; api_secret?: string }) => unknown;
  uploader: {
    upload: (file: string, options?: Record<string, unknown>) => Promise<unknown>;
    destroy: (publicId: string, options?: Record<string, unknown>) => Promise<unknown>;
    rename?: (
      fromPublicId: string,
      toPublicId: string,
      options?: Record<string, unknown>,
    ) => Promise<unknown>;
    explicit?: (publicId: string, options?: Record<string, unknown>) => Promise<unknown>;
  };
  url: (publicId: string, options?: Record<string, unknown>) => string;
  utils?: {
    private_download_url?: (
      publicId: string,
      format: string,
      options?: Record<string, unknown>,
    ) => string;
  };
}

const defaultSdk = cloudinarySdk as unknown as CloudinarySdkLike;
let activeSdk: CloudinarySdkLike = defaultSdk;

// Configured on first use rather than at module scope: an import must not fail
// when configuration is incomplete, and the credentials must not be frozen into
// the module graph at build time.
let configuredSdk: CloudinarySdkLike | null = null;

/**
 * Swap the underlying Cloudinary SDK (for unit/integration tests without
 * network calls). Pass `null` to restore the real SDK.
 */
export function setCloudinarySdk(sdk: CloudinarySdkLike | null): void {
  activeSdk = sdk ?? defaultSdk;
  configuredSdk = null;
}

export function getCloudinarySdk(): CloudinarySdkLike {
  return activeSdk;
}

function ensureConfiguredFor(sdk: CloudinarySdkLike): void {
  if (configuredSdk === sdk) return;
  const cloudName = serverEnv.CLOUDINARY_CLOUD_NAME;
  if (!cloudName) {
    if (sdk !== defaultSdk) {
      // Custom injected test doubles may manage their own credentials/state.
      configuredSdk = sdk;
      return;
    }
    throw new Error("CLOUDINARY_CLOUD_NAME is not configured");
  }
  sdk.config({
    cloud_name: cloudName,
    api_key: serverEnv.CLOUDINARY_API_KEY,
    api_secret: serverEnv.CLOUDINARY_API_SECRET,
  });
  configuredSdk = sdk;
}

export function ensureConfigured(): void {
  ensureConfiguredFor(activeSdk);
}

/**
 * T0.12 — the uploader the application actually calls.
 * T2.7 — hardened: uploads are always `type: "authenticated"`,
 * `use_filename: false`, `unique_filename: true` (enforced server-side),
 * and `filename_override` is never forwarded to Cloudinary.
 */
export interface UploadResult {
  public_id: string;
  secure_url: string;
  resource_type: string;
  format: string;
  bytes: number;
  created_at: string;
  type?: string;
}

/**
 * Upload options accepted by both backends. Cloudinary's own options are wider;
 * the fixture only honours `folder` and ignores the rest, which is why the type
 * is declared here instead of reusing the SDK's.
 *
 * Security-sensitive options (`type`, `use_filename`, `unique_filename`,
 * `filename_override`) remain in the type for backward compatibility with
 * existing callers, but are overridden server-side on Cloudinary uploads.
 */
export interface UploadOptions {
  folder?: string;
  invalidate?: boolean;
  resource_type?: string;
  filename_override?: string;
  use_filename?: boolean;
  unique_filename?: boolean;
  type?: string;
  [key: string]: unknown;
}

export interface DestroyOptions {
  invalidate?: boolean;
  resource_type?: string;
  type?: "authenticated" | "private" | "upload";
}

export interface SignedReadUrlOptions {
  ttlSeconds?: number;
  resourceType?: string;
  format?: string;
  attachment?: boolean;
  now?: () => number;
  sdk?: CloudinarySdkLike;
}

const CLOUDINARY_DELIVERY_HOST_RE = /^res(?:-\d+)?\.cloudinary\.com$/i;
const CLOUDINARY_RESOURCE_TYPES = new Set(["image", "raw", "video", "auto"]);

/**
 * Detects legacy public Cloudinary delivery URLs (`res.cloudinary.com/.../upload/...`).
 * Returns false for `authenticated`, `private`, API download URLs, S3 URLs, or
 * non-URLs.
 */
export function isPublicCloudinaryUrl(value: unknown): boolean {
  if (typeof value !== "string" || !value.trim()) return false;
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return false;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return false;
  if (!CLOUDINARY_DELIVERY_HOST_RE.test(url.hostname)) return false;
  const parts = url.pathname.split("/").filter(Boolean);
  if (parts.length < 3) return false;
  if (CLOUDINARY_RESOURCE_TYPES.has(parts[1] ?? "") && parts[2] === "upload") {
    return parts.length >= 4;
  }
  if (parts[1] === "upload") {
    return parts.length >= 3;
  }
  return false;
}

export interface ParsedCloudinaryLegacyUrl {
  cloudName: string;
  resourceType: string;
  publicId: string;
  format?: string;
}

/**
 * Extracts `{ cloudName, resourceType, publicId, format }` from a legacy
 * public Cloudinary delivery URL (`.../upload/...`). Returns `null` if the URL
 * is not a parseable public Cloudinary delivery URL.
 */
export function parseCloudinaryLegacyUrl(value: unknown): ParsedCloudinaryLegacyUrl | null {
  if (!isPublicCloudinaryUrl(value)) return null;
  const url = new URL((value as string).trim());
  const parts = url.pathname.split("/").filter(Boolean);
  const cloudName = parts[0] ?? "";
  const hasResourceType = CLOUDINARY_RESOURCE_TYPES.has(parts[1] ?? "") && parts[2] === "upload";
  const uploadIdx = hasResourceType ? 2 : 1;
  const resourceType = hasResourceType && parts[1] !== "auto" ? parts[1]! : "image";

  let rest = parts.slice(uploadIdx + 1);
  if (rest[0] && /^s--[A-Za-z0-9_-]+--$/.test(rest[0])) {
    rest = rest.slice(1);
  }
  const versionIdx = rest.findIndex((seg) => /^v\d+$/.test(seg));
  if (versionIdx >= 0) {
    rest = rest.slice(versionIdx + 1);
  }
  if (rest.length === 0) return null;

  const joined = decodeURIComponent(rest.join("/"));
  if (!joined) return null;

  const extMatch = /\.([a-zA-Z0-9]{1,10})$/.exec(joined);
  const format = extMatch ? extMatch[1].toLowerCase() : undefined;
  const publicId =
    resourceType === "raw" ? joined : extMatch ? joined.slice(0, -extMatch[0].length) : joined;
  if (!publicId) return null;

  return { cloudName, resourceType, publicId, ...(format ? { format } : {}) };
}

/**
 * Redacts a persisted delivery URL from an `UploadResult` so callers store
 * only `public_id` / `storageId` and never persist a Cloudinary `secure_url`.
 */
export function redactPersistedUrl<T extends { secure_url?: string }>(result: T): T {
  return { ...result, secure_url: "" };
}

export function clampSignedUrlTtlSeconds(ttlSeconds?: number): number {
  if (ttlSeconds === undefined) return DEFAULT_SIGNED_URL_TTL_SECONDS;
  if (!Number.isFinite(ttlSeconds)) {
    throw new Error("Signed URL TTL must be a finite number");
  }
  return Math.max(1, Math.min(MAX_SIGNED_URL_TTL_SECONDS, Math.floor(ttlSeconds)));
}

function hasSignatureIndicator(parsed: URL): boolean {
  if (parsed.searchParams.has("signature") || parsed.searchParams.has("__cld_token__")) {
    return true;
  }
  const segments = parsed.pathname.split("/").filter(Boolean);
  return segments.some((seg) => /^s--[A-Za-z0-9_-]+--$/.test(seg));
}

function sanitizeUploadOptions(options?: UploadOptions): Record<string, unknown> {
  const source = options ?? {};
  const sanitized: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(source)) {
    if (
      key === "type" ||
      key === "use_filename" ||
      key === "unique_filename" ||
      key === "filename_override"
    ) {
      continue;
    }
    sanitized[key] = value;
  }
  return {
    ...sanitized,
    type: "authenticated",
    use_filename: false,
    unique_filename: true,
  };
}

export function createCloudinaryClient(deps?: {
  sdk?: CloudinarySdkLike;
  now?: () => number;
  fixturesEnabled?: () => boolean;
}) {
  const resolveSdk = (override?: CloudinarySdkLike) => override ?? deps?.sdk ?? activeSdk;
  const resolveFixtures = () =>
    deps?.fixturesEnabled ? deps.fixturesEnabled() : fixturesEnabled();
  const resolveNow = (override?: () => number) => (override ?? deps?.now ?? Date.now)();

  const clientUploader = {
    upload: async (dataUri: string, options?: UploadOptions): Promise<UploadResult> => {
      if (resolveFixtures()) return fixtureUpload(dataUri, options ?? {});
      const sdk = resolveSdk();
      ensureConfiguredFor(sdk);
      const enforcedOptions = sanitizeUploadOptions(options);
      const result = await sdk.uploader.upload(dataUri, enforcedOptions);
      return result as unknown as UploadResult;
    },
    destroy: async (publicId: string, options?: DestroyOptions): Promise<{ result: string }> => {
      if (resolveFixtures()) return fixtureDestroy(publicId);
      const sdk = resolveSdk();
      ensureConfiguredFor(sdk);
      const result = await sdk.uploader.destroy(publicId, {
        ...options,
        type: options?.type ?? "authenticated",
      });
      return { result: (result as { result?: string })?.result ?? "ok" };
    },
  };

  const clientSignedReadUrl = (publicId: string, options?: SignedReadUrlOptions): string => {
    const trimmedId = typeof publicId === "string" ? publicId.trim() : "";
    if (!trimmedId) {
      throw new Error("publicId is required to generate a signed Cloudinary URL");
    }
    const sdk = resolveSdk(options?.sdk);
    if (!options?.sdk && !deps?.sdk && resolveFixtures() && sdk === defaultSdk) {
      return "";
    }
    ensureConfiguredFor(sdk);

    const ttlSeconds = clampSignedUrlTtlSeconds(options?.ttlSeconds);
    const nowSeconds = Math.floor(resolveNow(options?.now) / 1000);
    const expiresAt = nowSeconds + ttlSeconds;
    const rawResourceType = options?.resourceType?.trim();
    const resourceType = rawResourceType && rawResourceType !== "auto" ? rawResourceType : "image";

    let generated: string;
    if (typeof sdk.utils?.private_download_url === "function") {
      generated = sdk.utils.private_download_url(trimmedId, options?.format ?? "", {
        type: "authenticated",
        resource_type: resourceType,
        ...(options?.attachment !== undefined ? { attachment: options.attachment } : {}),
        expires_at: expiresAt,
      });
    } else {
      generated = sdk.url(trimmedId, {
        type: "authenticated",
        sign_url: true,
        secure: true,
        resource_type: resourceType,
        ...(options?.format ? { format: options.format } : {}),
        expires_at: expiresAt,
      });
    }

    let parsed: URL;
    try {
      parsed = new URL(generated);
    } catch {
      throw new Error("Cloudinary signedReadUrl produced an invalid URL");
    }
    if (
      parsed.protocol !== "https:" ||
      isPublicCloudinaryUrl(generated) ||
      !hasSignatureIndicator(parsed)
    ) {
      throw new Error("Refusing to return an unsigned or public Cloudinary URL");
    }
    return generated;
  };

  return {
    ensureConfigured: () => ensureConfiguredFor(resolveSdk()),
    uploader: clientUploader,
    signedReadUrl: clientSignedReadUrl,
  };
}

const defaultClient = createCloudinaryClient();

export const uploader = defaultClient.uploader;
export const signedReadUrl = defaultClient.signedReadUrl;
export { ensureConfiguredFor as _ensureConfiguredFor };
