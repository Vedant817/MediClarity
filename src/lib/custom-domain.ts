// P7 T7.12: white-label custom domain validation and host->org resolution.
// Unverified domains are strictly rejected (never serve another org's branding).
import { createHmac, timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";

export interface DomainMappingRecord {
  readonly host: string;
  readonly orgId: string;
  readonly verified: boolean;
}

export interface DomainStore {
  getByHost(host: string): Promise<DomainMappingRecord | null>;
}

const HOST_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

export function normalizeHostHeader(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed || trimmed.length > 253) return null;
  if (/[\s/\\?#@,*:\x00-\x1f\x7f]/.test(trimmed)) return null;
  const host = trimmed.replace(/\.$/, "");
  if (!host || host === "localhost" || isIP(host) !== 0) return null;
  const labels = host.split(".");
  if (labels.length < 2) return null;
  if (!labels.every((label) => HOST_LABEL_RE.test(label))) return null;
  return host;
}

export function buildDomainVerificationRecord(
  host: string,
  orgId: string,
  secret: string,
): {
  readonly recordName: string;
  readonly expectedValue: string;
} {
  const normalized = normalizeHostHeader(host);
  if (!normalized) throw new Error("Invalid custom domain hostname");
  if (!orgId.trim() || !secret) throw new Error("orgId and secret are required");
  const digest = createHmac("sha256", secret)
    .update(`mediclarity-domain-verify:${orgId.trim()}:${normalized}`)
    .digest("hex")
    .slice(0, 32);
  return {
    recordName: `_mediclarity-verify.${normalized}`,
    expectedValue: `mediclarity-verify=${digest}`,
  };
}

export function verifyDomainTxtRecord(supplied: string, expected: string): boolean {
  const left = Buffer.from(supplied.trim(), "utf8");
  const right = Buffer.from(expected.trim(), "utf8");
  if (left.length === 0 || left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

export async function resolveOrgForHost(
  rawHost: string | null | undefined,
  store: DomainStore,
): Promise<string | null> {
  const host = normalizeHostHeader(rawHost);
  if (!host) return null;
  const record = await store.getByHost(host);
  if (!record || record.verified !== true) return null;
  return record.orgId;
}
