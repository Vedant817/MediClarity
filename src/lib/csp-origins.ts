// Pure CSP origin derivation from configured endpoint URLs (extracted from
// next.config.ts so the policy is unit/property-testable without loading
// the whole Next config). Contract: only well-formed HTTPS URLs contribute
// an origin; anything else (unset, malformed, non-HTTPS) contributes ""
// (fail closed — voice-auth enforces its own clear runtime error).

function parseHttpsUrl(raw: string | undefined): URL | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  try {
    const url = new URL(trimmed);
    if (url.protocol !== "https:") return null;
    // Reject degenerate hosts ("https://.") that URL parses but no browser
    // could ever connect to — config garbage must not enter the policy.
    // A single trailing dot (valid FQDN root) is preserved, matching the
    // pre-extraction behavior for well-formed endpoints.
    if (!/^[a-z0-9]([a-z0-9.-]*[a-z0-9])?\.?$/.test(url.hostname)) {
      return null;
    }
    return url;
  } catch {
    return null;
  }
}

export function httpsOriginFrom(raw: string | undefined): string {
  return parseHttpsUrl(raw)?.origin ?? "";
}

/** Extra connect-src entries for the voice worker: https origin + wss twin. */
export function voiceConnectSrcFrom(raw: string | undefined): string {
  const url = parseHttpsUrl(raw);
  return url ? ` ${url.origin} wss://${url.host}` : "";
}

/** Extra connect-src entry for S3-compatible report storage. */
export function s3ConnectSrcFrom(raw: string | undefined): string {
  const origin = httpsOriginFrom(raw);
  return origin ? ` ${origin}` : "";
}
