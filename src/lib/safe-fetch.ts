// P6 T2.10: SSRF-safe outbound document fetch.
//
// The hostname is resolved once, every answer is validated, and the connection
// is pinned to one validated address through a custom `lookup`, so a second
// DNS answer (rebinding) can never redirect the socket. Redirects are followed
// manually and re-validated per hop. HTTPS only, bounded body, bounded time.

import { lookup as dnsLookup } from "node:dns/promises";
import https from "node:https";
import { isIP } from "node:net";
import { isNonPublicAddress } from "./safe-url.ts";

export class SafeFetchError extends Error {
  code: string;
  constructor(message: string, code: string) {
    super(message);
    this.name = "SafeFetchError";
    this.code = code;
  }
}

export const SAFE_FETCH_LIMITS = {
  maxBytes: 20 * 1024 * 1024,
  timeoutMs: 15_000,
  maxRedirects: 3,
} as const;

/** Report documents only; anything else is refused before reading the body. */
export const ALLOWED_CONTENT_TYPES = new Set([
  "application/pdf",
  "image/jpeg",
  "image/png",
  "image/webp",
]);

type Resolved = { address: string; family: number };

type FetchResponse = {
  status: number;
  headers: Headers;
  body: AsyncIterable<Uint8Array>;
};

export type SafeFetchDeps = {
  resolve?: (hostname: string) => Promise<Resolved[]>;
  request?: (url: URL, pinned: Resolved, signal: AbortSignal) => Promise<FetchResponse>;
  /** Test seams for the bounds; production uses SAFE_FETCH_LIMITS. */
  limits?: { maxBytes?: number; timeoutMs?: number; maxRedirects?: number };
};

function defaultResolve(hostname: string): Promise<Resolved[]> {
  return dnsLookup(hostname, { all: true, verbatim: true });
}

/**
 * Resolve a hostname and refuse unless every answer is public. Returns the one
 * address the connection will be pinned to (IPv4 preferred, any is validated).
 */
export async function resolvePublicAddress(
  hostname: string,
  resolve: (hostname: string) => Promise<Resolved[]> = defaultResolve,
): Promise<Resolved> {
  const literal = isIP(hostname);
  const answers: Resolved[] = literal
    ? [{ address: hostname, family: literal }]
    : await resolve(hostname);
  if (answers.length === 0) throw new SafeFetchError("Host did not resolve", "dns");
  for (const answer of answers) {
    if (isNonPublicAddress(answer.address)) {
      throw new SafeFetchError("Host resolves to a non-public address", "private_address");
    }
  }
  return answers.find((answer) => answer.family === 4) ?? answers[0];
}

function httpsRequest(url: URL, pinned: Resolved, signal: AbortSignal): Promise<FetchResponse> {
  return new Promise((resolve, reject) => {
    const request = https.request(
      url,
      {
        method: "GET",
        signal,
        headers: {
          accept: "application/pdf,image/jpeg,image/png,image/webp",
          "user-agent": "MediClarity/1.0 (+https://mediclarity.app)",
        },
        // Pin the socket to the validated address; SNI and certificate
        // validation still use the real hostname.
        lookup: (_hostname, options, callback) => {
          const all = (options as { all?: boolean }).all;
          if (all) callback(null, [{ address: pinned.address, family: pinned.family }]);
          else callback(null, pinned.address, pinned.family);
        },
      },
      (response) => {
        resolve({
          status: response.statusCode ?? 0,
          headers: new Headers(
            Object.entries(response.headers).filter(([, value]) => typeof value === "string") as [
              string,
              string,
            ][],
          ),
          body: response,
        });
      },
    );
    request.on("error", reject);
    request.end();
  });
}

async function readBounded(body: AsyncIterable<Uint8Array>, maxBytes: number): Promise<Uint8Array> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of body) {
    size += chunk.byteLength;
    if (size > maxBytes) {
      throw new SafeFetchError("Response is larger than the limit", "too_large");
    }
    chunks.push(Buffer.from(chunk));
  }
  return new Uint8Array(Buffer.concat(chunks));
}

/**
 * Fetch a report document from an untrusted URL. Returns validated bytes and
 * their declared content type; magic bytes are checked by the caller.
 */
export async function safeFetchDocument(
  input: string,
  deps: SafeFetchDeps = {},
): Promise<{ url: string; contentType: string; bytes: Uint8Array }> {
  const request = deps.request ?? httpsRequest;
  const resolve = deps.resolve ?? defaultResolve;
  const limits = { ...SAFE_FETCH_LIMITS, ...deps.limits };
  const signal = AbortSignal.timeout(limits.timeoutMs);
  let current = new URL(input);

  for (let hop = 0; hop <= limits.maxRedirects; hop += 1) {
    if (current.protocol !== "https:") {
      throw new SafeFetchError("Only HTTPS URLs are allowed", "protocol");
    }
    if (current.username || current.password) {
      throw new SafeFetchError("URLs with credentials are not allowed", "credentials");
    }
    const pinned = await resolvePublicAddress(current.hostname, resolve);
    const response = await request(current, pinned, signal);

    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get("location");
      if (!location) throw new SafeFetchError("Redirect without a location", "redirect");
      current = new URL(location, current);
      continue;
    }
    if (response.status < 200 || response.status >= 300) {
      throw new SafeFetchError(`Upstream returned ${response.status}`, "status");
    }
    const contentType = (response.headers.get("content-type") ?? "")
      .split(";")[0]
      .trim()
      .toLowerCase();
    if (!ALLOWED_CONTENT_TYPES.has(contentType)) {
      throw new SafeFetchError(
        `Unsupported content type: ${contentType || "none"}`,
        "content_type",
      );
    }
    const declared = Number(response.headers.get("content-length"));
    if (Number.isFinite(declared) && declared > limits.maxBytes) {
      throw new SafeFetchError("Response is larger than the limit", "too_large");
    }
    const bytes = await readBounded(response.body, limits.maxBytes);
    return { url: current.toString(), contentType, bytes };
  }
  throw new SafeFetchError("Too many redirects", "redirects");
}
