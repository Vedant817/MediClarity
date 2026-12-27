import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

export const INVITE_TOKEN_BYTES = 32;
export const INVITE_TOKEN_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const INVITE_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/;

export type OrgInviteToken = {
  token: string;
  tokenHash: string;
  expiresAt: Date;
};

export function isValidOrgInviteToken(value: unknown): value is string {
  return typeof value === "string" && INVITE_TOKEN_PATTERN.test(value);
}

/**
 * Computes the lowercase SHA-256 hex digest persisted in `Membership.inviteTokenHash`.
 * Raw invite tokens must never be persisted.
 */
export function hashOrgInviteToken(token: string): string {
  if (typeof token !== "string" || token.length === 0) {
    throw new TypeError("Invite token must be a non-empty string");
  }
  return createHash("sha256").update(token, "utf8").digest("hex");
}

export function createOrgInviteToken(opts?: { ttlMs?: number; now?: Date }): OrgInviteToken {
  const ttlMs = opts?.ttlMs ?? INVITE_TOKEN_TTL_MS;
  if (!Number.isFinite(ttlMs) || ttlMs <= 0) {
    throw new RangeError("ttlMs must be a positive finite number");
  }
  const nowMs = (opts?.now ?? new Date()).getTime();
  if (!Number.isFinite(nowMs)) {
    throw new RangeError("now must be a valid Date");
  }

  const token = randomBytes(INVITE_TOKEN_BYTES).toString("base64url");
  return {
    token,
    tokenHash: hashOrgInviteToken(token),
    expiresAt: new Date(nowMs + ttlMs),
  };
}

/**
 * Constant-time verification of a raw invite token against the stored SHA-256 hex digest,
 * failing closed on malformed tokens, malformed hashes, or expired timestamps.
 */
export function verifyOrgInviteToken(
  rawToken: string,
  expectedHash: string,
  opts?: { expiresAt?: Date | string | null; now?: Date },
): boolean {
  if (opts?.expiresAt !== undefined && opts.expiresAt !== null) {
    const expiryMs =
      opts.expiresAt instanceof Date ? opts.expiresAt.getTime() : Date.parse(opts.expiresAt);
    const nowMs = (opts?.now ?? new Date()).getTime();
    if (!Number.isFinite(expiryMs) || !Number.isFinite(nowMs) || expiryMs <= nowMs) {
      return false;
    }
  }

  if (!isValidOrgInviteToken(rawToken)) {
    return false;
  }
  if (typeof expectedHash !== "string") {
    return false;
  }
  const normalizedExpected = expectedHash.toLowerCase();
  if (!SHA256_HEX_PATTERN.test(normalizedExpected)) {
    return false;
  }

  const actualDigest = createHash("sha256").update(rawToken, "utf8").digest();
  const expectedDigest = Buffer.from(normalizedExpected, "hex");
  if (actualDigest.byteLength !== expectedDigest.byteLength) {
    return false;
  }
  return timingSafeEqual(actualDigest, expectedDigest);
}
