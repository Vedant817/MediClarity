// T9.6 - Data-residency endpoint enforcement (cell-based).
//
// An org belongs to exactly one residency cell (`orgRegion`, e.g. "IN").
// Every PHI store / inference endpoint configured for that org must live in
// a region belonging to the same cell, or be loopback/internal (a
// co-located sidecar or cluster-local service never leaves the cell).
// `assertRegionEndpointMatch` throws on any mismatch so a misconfigured
// endpoint (e.g. a `us-east-1` bucket for an "IN" org) fails fast at
// configuration/startup time instead of silently exporting PHI.
//
// Pure and configurable: the allowlist is data passed in or the default
// below - nothing is read from the environment here. Endpoint URLs are
// parsed, never echoed: error messages contain only the hostname, never
// userinfo, path, or query (which may carry credentials).

/** Region tokens accepted for the India cell. */
export const INDIA_REGION_TOKENS = [
  "ap-south-1",
  "ap-south-2",
  "asia-south1",
  "asia-south2",
  "centralindia",
] as const;

/**
 * Default cell -> region-token allowlist. Future cells (EU/US) are added
 * here or supplied per-call via `options.regionAllowlist`; an org region
 * with no allowlist entry fails closed.
 */
export const DEFAULT_REGION_ENDPOINT_ALLOWLIST: Readonly<Record<string, readonly string[]>> = {
  IN: INDIA_REGION_TOKENS,
};

/** Hostname suffixes that always denote an in-cell internal name. */
export const INTERNAL_HOST_SUFFIXES = [
  ".localhost",
  ".local",
  ".internal",
  ".cluster.local",
  ".svc.cluster.local",
] as const;

export class ResidencyMismatchError extends Error {
  readonly code = "REGION_ENDPOINT_MISMATCH";

  constructor(message: string) {
    super(message);
    this.name = "ResidencyMismatchError";
  }
}

/**
 * Trusted cloud provider suffixes where a region label immediately precedes
 * the suffix (e.g. `s3.ap-south-1.amazonaws.com` or
 * `storage.asia-south1.rep.googleapis.com`). Prevents spoofed domains like
 * `evil.ap-south-1.attacker.com` from passing residency checks.
 */
export const DEFAULT_TRUSTED_CLOUD_SUFFIXES = [
  ".amazonaws.com",
  ".rep.googleapis.com",
  ".googleapis.com",
  ".cloudapp.azure.com",
  ".blob.core.windows.net",
  ".digitaloceanspaces.com",
  ".mongodb.net",
] as const;

export interface RegionEndpointOptions {
  /**
   * Cell -> region-token allowlist replacing the default. Keys are
   * case-insensitive org regions; tokens are matched directly before a
   * trusted cloud suffix (case-insensitively).
   */
  regionAllowlist?: Readonly<Record<string, readonly string[]>>;
  /** Extra internal hostname suffixes (dot-prefixed), e.g. ".corp". */
  internalHostSuffixes?: readonly string[];
  /** Extra trusted cloud provider suffixes (dot-prefixed), e.g. ".mycloud.in". */
  trustedCloudSuffixes?: readonly string[];
}

export interface RegionEndpointMatch {
  ok: true;
  orgRegion: string;
  service: string;
  hostname: string;
  matchedRule: "region_token" | "loopback_or_internal";
}

function isPrivateIpv4(hostname: string): boolean {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/u.exec(hostname);
  if (!match) return false;
  // Reject leading-zero octets (e.g. `010.0.0.1`) that octal-capable resolvers
  // could map to a public IP (`8.0.0.1`) after passing a decimal check.
  if (match.slice(1).some((part) => /^0\d/u.test(part))) return false;
  const octets = match.slice(1).map(Number);
  if (octets.some((octet) => !Number.isInteger(octet) || octet < 0 || octet > 255)) {
    return false;
  }
  const [a, b] = octets;
  if (a === 10) return true;
  if (a === 192 && b === 168) return true;
  return a === 172 && b >= 16 && b <= 31;
}

/**
 * True for loopback and in-cell internal hostnames: `localhost` (and
 * subdomains), bare loopback IPs, RFC1918 private IPs, single-label
 * service names (compose/Kubernetes DNS, e.g. `valkey`, `s3`), and known
 * internal suffixes (`.local`, `.internal`, `.cluster.local`, ...).
 */
export function isLoopbackOrInternalHostname(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/gu, "");
  if (host === "localhost" || host === "127.0.0.1" || host === "::1") return true;
  if (isPrivateIpv4(host)) return true;
  if (!host.includes(".")) return host.length > 0; // single-label service name
  return INTERNAL_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix));
}

function normalizeRegion(value: unknown, label: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new TypeError(`${label} must be a non-empty string`);
  }
  return value.trim().toUpperCase();
}

function normalizeAllowlist(
  allowlist: Readonly<Record<string, readonly string[]>>,
): Map<string, readonly string[]> {
  const normalized = new Map<string, readonly string[]>();
  for (const [region, tokens] of Object.entries(allowlist)) {
    const key = normalizeRegion(region, "allowlist region");
    if (!Array.isArray(tokens) || tokens.length === 0) {
      throw new TypeError(
        `allowlist for region "${key}" must be a non-empty array of region tokens`,
      );
    }
    const cleaned = tokens.map((token) => {
      if (typeof token !== "string" || token.trim().length === 0) {
        throw new TypeError(`region tokens for "${key}" must be non-empty strings`);
      }
      return token.trim().toLowerCase();
    });
    normalized.set(key, cleaned);
  }
  return normalized;
}

function hostnameMatchesRegionToken(
  hostname: string,
  tokens: readonly string[],
  trustedCloudSuffixes: readonly string[],
): boolean {
  const host = hostname.toLowerCase();
  for (const suffix of trustedCloudSuffixes) {
    if (!host.endsWith(suffix)) continue;
    const prefix = host.slice(0, -suffix.length);
    const lastLabel = prefix.split(".").at(-1) ?? "";
    if (tokens.includes(lastLabel)) return true;
  }
  return false;
}

/**
 * Assert that `endpointUrl` is an allowed endpoint for `service` in the
 * org's residency cell. Returns the match details on success; throws
 * {@link ResidencyMismatchError} on a region mismatch and `TypeError` on
 * malformed arguments (fail closed in both cases).
 */
export function assertRegionEndpointMatch(
  orgRegion: string,
  service: string,
  endpointUrl: string,
  options: RegionEndpointOptions = {},
): RegionEndpointMatch {
  const region = normalizeRegion(orgRegion, "orgRegion");
  if (typeof service !== "string" || !/^[a-z][a-z0-9_-]*$/iu.test(service) || service.length > 64) {
    throw new TypeError(
      'service must be a label like "s3", "mongo", "gateway" (letters, digits, - or _)',
    );
  }
  if (typeof endpointUrl !== "string" || endpointUrl.trim().length === 0) {
    throw new TypeError("endpointUrl must be a non-empty URL string");
  }

  let parsed: URL;
  try {
    parsed = new URL(endpointUrl);
  } catch {
    throw new TypeError(`endpointUrl for service "${service}" is not a valid URL`);
  }
  const hostname = parsed.hostname.toLowerCase();
  if (hostname.length === 0) {
    throw new TypeError(`endpointUrl for service "${service}" has no hostname`);
  }

  const extraSuffixes = (options.internalHostSuffixes ?? []).map((suffix) => {
    if (typeof suffix !== "string" || !suffix.startsWith(".") || suffix.trim() !== suffix) {
      throw new TypeError(
        'internalHostSuffixes entries must be dot-prefixed suffixes like ".corp"',
      );
    }
    return suffix.toLowerCase();
  });
  const isInternal =
    isLoopbackOrInternalHostname(hostname) ||
    extraSuffixes.some((suffix) => hostname.endsWith(suffix));
  if (isInternal) {
    return { ok: true, orgRegion: region, service, hostname, matchedRule: "loopback_or_internal" };
  }

  const allowlist = normalizeAllowlist(
    options.regionAllowlist ?? DEFAULT_REGION_ENDPOINT_ALLOWLIST,
  );
  const tokens = allowlist.get(region);
  if (!tokens) {
    throw new ResidencyMismatchError(
      `no residency allowlist configured for org region "${region}" (service "${service}", host "${hostname}"); refusing to guess`,
    );
  }
  const extraCloudSuffixes = (options.trustedCloudSuffixes ?? []).map((suffix) => {
    if (typeof suffix !== "string" || !suffix.startsWith(".") || suffix.trim() !== suffix) {
      throw new TypeError(
        'trustedCloudSuffixes entries must be dot-prefixed suffixes like ".mycloud.in"',
      );
    }
    return suffix.toLowerCase();
  });
  const trustedCloudSuffixes = [...DEFAULT_TRUSTED_CLOUD_SUFFIXES, ...extraCloudSuffixes];
  if (!hostnameMatchesRegionToken(hostname, tokens, trustedCloudSuffixes)) {
    throw new ResidencyMismatchError(
      `endpoint for service "${service}" in org region "${region}" must be in one of ` +
        `[${tokens.join(", ")}] or loopback/internal; got host "${hostname}"`,
    );
  }
  return { ok: true, orgRegion: region, service, hostname, matchedRule: "region_token" };
}

/** Boolean companion to {@link assertRegionEndpointMatch} (never throws for mismatch). */
export function isRegionEndpointMatch(
  orgRegion: string,
  service: string,
  endpointUrl: string,
  options: RegionEndpointOptions = {},
): boolean {
  try {
    assertRegionEndpointMatch(orgRegion, service, endpointUrl, options);
    return true;
  } catch {
    return false;
  }
}
