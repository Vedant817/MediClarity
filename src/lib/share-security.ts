import { createHmac, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";

export const MAX_SHARE_PIN_ATTEMPTS = 5;
export const SHARE_PIN_LOCKOUT_MS = 15 * 60 * 1000;
export const MAX_SHARE_VIEWS = 1000;
export const MAX_WATERMARK_LENGTH = 80;

export type SharePinKind = "pin6" | "birth_year";

export type PasscodeValidationResult = { ok: true; value: string } | { ok: false; error: string };

const SCRYPT_KEY_BYTES = 64;
const SCRYPT_SALT_BYTES = 16;
const HEX_PATTERN = /^[a-f0-9]+$/i;
const COOKIE_PREFIX = "mc_share_unlock_";

/**
 * Hash a share passcode using scrypt with a 16-byte random salt.
 * Format: `scrypt$<saltHex>$<hashHex>`.
 */
export function hashSharePasscode(code: string, saltHex?: string): string {
  if (typeof code !== "string" || code.length === 0) {
    throw new Error("Passcode must be a non-empty string");
  }
  let salt: string;
  if (saltHex !== undefined) {
    if (
      typeof saltHex !== "string" ||
      saltHex.length < 32 ||
      saltHex.length % 2 !== 0 ||
      !HEX_PATTERN.test(saltHex)
    ) {
      throw new Error("saltHex must be at least 16 bytes of valid hex");
    }
    salt = saltHex.toLowerCase();
  } else {
    salt = randomBytes(SCRYPT_SALT_BYTES).toString("hex");
  }
  const derived = scryptSync(code, Buffer.from(salt, "hex"), SCRYPT_KEY_BYTES).toString("hex");
  return `scrypt$${salt}$${derived}`;
}

/**
 * Constant-time verification of a share passcode against a stored `scrypt$...` hash.
 * Rejects malformed inputs cleanly without throwing.
 */
export function verifySharePasscode(code: unknown, stored: unknown): boolean {
  if (typeof code !== "string" || code.length === 0 || typeof stored !== "string") {
    return false;
  }
  const parts = stored.split("$");
  if (parts.length !== 3) return false;
  const [scheme, saltHex, hashHex] = parts;
  if (
    scheme !== "scrypt" ||
    saltHex.length < 32 ||
    saltHex.length % 2 !== 0 ||
    !HEX_PATTERN.test(saltHex) ||
    hashHex.length < 32 ||
    hashHex.length % 2 !== 0 ||
    !HEX_PATTERN.test(hashHex)
  ) {
    return false;
  }
  try {
    const expected = Buffer.from(hashHex, "hex");
    const derived = scryptSync(code, Buffer.from(saltHex, "hex"), expected.length);
    if (derived.length !== expected.length) return false;
    return timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

/**
 * Validate user-supplied share passcode against the selected policy (`pin6` or `birth_year`).
 */
export function validatePasscodeInput(
  kind: unknown,
  value: unknown,
  currentYear = new Date().getUTCFullYear(),
): PasscodeValidationResult {
  if (typeof value !== "string") {
    return { ok: false, error: "Passcode must be a string" };
  }
  if (kind === "pin6") {
    if (!/^[0-9]{6}$/.test(value)) {
      return { ok: false, error: "Passcode must be exactly 6 digits" };
    }
    return { ok: true, value };
  }
  if (kind === "birth_year") {
    if (!/^[0-9]{4}$/.test(value)) {
      return { ok: false, error: "Birth year must be a 4-digit year" };
    }
    const year = Number(value);
    if (year < 1900 || year > currentYear) {
      return { ok: false, error: `Birth year must be between 1900 and ${currentYear}` };
    }
    return { ok: true, value };
  }
  return { ok: false, error: "Unsupported passcode kind" };
}

/**
 * Whether a share link is currently locked out after repeated failed passcode attempts.
 */
export function isShareLocked(
  share: { lockedUntil?: Date | string | number | null } | null | undefined,
  now: Date | number = new Date(),
): boolean {
  if (!share?.lockedUntil) return false;
  const lockedMs =
    share.lockedUntil instanceof Date
      ? share.lockedUntil.getTime()
      : new Date(share.lockedUntil).getTime();
  const nowMs = now instanceof Date ? now.getTime() : now;
  if (!Number.isFinite(lockedMs) || !Number.isFinite(nowMs)) return false;
  return lockedMs > nowMs;
}

/**
 * Cookie name scoped to the tokenHash prefix so distinct share links do not collide.
 */
export function shareUnlockCookieName(tokenHash: string): string {
  return `${COOKIE_PREFIX}${tokenHash.slice(0, 16)}`;
}

function cookieSignature(tokenHash: string, expStr: string, secret: string): string {
  return createHmac("sha256", secret)
    .update(`share-unlock:${tokenHash}:${expStr}`)
    .digest("base64url");
}

function timingSafeEqualUtf8(left: string, right: string): boolean {
  const leftBuf = Buffer.from(left, "utf8");
  const rightBuf = Buffer.from(right, "utf8");
  if (leftBuf.length !== rightBuf.length) return false;
  return timingSafeEqual(leftBuf, rightBuf);
}

/**
 * Sign a short-lived share unlock cookie bound to `tokenHash` and `expiresAtMs`.
 */
export function signShareUnlockCookie(
  tokenHash: string,
  secret: string,
  expiresAtMs: number,
): string {
  if (!tokenHash || typeof tokenHash !== "string") {
    throw new Error("tokenHash is required");
  }
  if (!secret || typeof secret !== "string") {
    throw new Error("secret is required");
  }
  if (!Number.isFinite(expiresAtMs) || expiresAtMs <= 0) {
    throw new Error("expiresAtMs must be a positive timestamp");
  }
  const expStr = String(Math.floor(expiresAtMs));
  return `${expStr}.${cookieSignature(tokenHash, expStr, secret)}`;
}

/**
 * Verify a share unlock cookie using constant-time HMAC comparison.
 * Accepts an optional `previousSecret` to support secret rotation (T2.17).
 */
export function verifyShareUnlockCookie(
  cookieValue: string | null | undefined,
  tokenHash: string,
  secret: string | null | undefined,
  nowMs: number = Date.now(),
  previousSecret?: string | null,
): boolean {
  if (!cookieValue || typeof cookieValue !== "string" || !tokenHash) {
    return false;
  }
  const dot = cookieValue.indexOf(".");
  if (dot <= 0 || dot === cookieValue.length - 1 || cookieValue.indexOf(".", dot + 1) !== -1) {
    return false;
  }
  const expStr = cookieValue.slice(0, dot);
  const sig = cookieValue.slice(dot + 1);
  if (!/^\d+$/.test(expStr) || !/^[A-Za-z0-9_-]{43}$/.test(sig)) {
    return false;
  }
  const expMs = Number(expStr);
  if (!Number.isSafeInteger(expMs) || !Number.isFinite(nowMs) || expMs <= nowMs) {
    return false;
  }

  const candidates = [secret, previousSecret].filter(
    (candidate): candidate is string => typeof candidate === "string" && candidate.length > 0,
  );
  if (candidates.length === 0) return false;

  for (const key of candidates) {
    const expected = cookieSignature(tokenHash, expStr, key);
    if (timingSafeEqualUtf8(sig, expected)) return true;
  }
  return false;
}

/**
 * Sanitize an optional watermark label: strip control chars, collapse spaces, cap at 80 chars.
 */
export function sanitizeWatermarkLabel(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const cleaned = value
    .replace(/[\x00-\x1f\x7f]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return undefined;
  return cleaned.slice(0, MAX_WATERMARK_LENGTH);
}

/**
 * Build a subtle watermark string for shared views and share-originated packets.
 */
export function formatShareWatermark(
  expiresAt: Date | string | number,
  label?: string | null,
): string {
  const date = new Date(expiresAt);
  const day = Number.isNaN(date.valueOf()) ? "" : date.toISOString().slice(0, 10);
  const cleanLabel = sanitizeWatermarkLabel(label);
  if (cleanLabel) {
    return day ? `${cleanLabel} — expires ${day}` : cleanLabel;
  }
  return day ? `Shared copy — expires ${day}` : "Shared copy";
}

/**
 * Pure predicate mirroring `recordShareView`'s atomic maxViews check.
 */
export function canRecordShareView(
  share: {
    expiresAt: Date | string | number;
    revokedAt?: Date | string | null;
    maxViews?: number | null;
    viewCount?: number | null;
  },
  now: Date = new Date(),
): boolean {
  if (share.revokedAt) return false;
  const expiresMs = new Date(share.expiresAt).getTime();
  if (!Number.isFinite(expiresMs) || expiresMs <= now.getTime()) return false;
  if (share.maxViews === undefined || share.maxViews === null) return true;
  const current = share.viewCount ?? 0;
  return current < share.maxViews;
}
