import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { jsPDF } from "jspdf";

import {
  canRecordShareView,
  formatShareWatermark,
  hashSharePasscode,
  isShareLocked,
  MAX_SHARE_PIN_ATTEMPTS,
  sanitizeWatermarkLabel,
  SHARE_PIN_LOCKOUT_MS,
  shareUnlockCookieName,
  signShareUnlockCookie,
  validatePasscodeInput,
  verifySharePasscode,
  verifyShareUnlockCookie,
} from "../src/lib/share-security.ts";
import { buildDoctorPacket } from "../src/lib/doctor-packet.ts";
import { pdfPages } from "../scripts/dev/pdf-text.mjs";
import {
  migrateLegacyShareTokens,
  planShareTokenMigration,
} from "../scripts/migrations/20261226-hash-share-tokens.ts";

test("hashSharePasscode and verifySharePasscode use scrypt with 16-byte salt and constant-time compare", () => {
  const hashA = hashSharePasscode("123456");
  const hashB = hashSharePasscode("123456");
  assert.notEqual(hashA, hashB, "random salts must produce distinct digests");
  assert.match(hashA, /^scrypt\$[a-f0-9]{32}\$[a-f0-9]{128}$/);

  const deterministic = hashSharePasscode("1989", "00112233445566778899aabbccddeeff");
  assert.ok(deterministic.startsWith("scrypt$00112233445566778899aabbccddeeff$"));

  assert.equal(verifySharePasscode("123456", hashA), true);
  assert.equal(verifySharePasscode("123457", hashA), false);
  assert.equal(verifySharePasscode("1989", deterministic), true);

  // Reject malformed values cleanly without throwing.
  for (const malformed of [
    "",
    "plain",
    "pbkdf2$00112233445566778899aabbccddeeff$00112233445566778899aabbccddeeff",
    "scrypt$short$00112233445566778899aabbccddeeff",
    "scrypt$00112233445566778899aabbccddeeff$nothex!",
    "scrypt$00112233445566778899aabbccddeeff$abc",
    null,
    undefined,
    42,
  ]) {
    assert.equal(verifySharePasscode("123456", malformed), false);
  }
  assert.equal(verifySharePasscode("", hashA), false);
  assert.equal(verifySharePasscode(null, hashA), false);
});

test("validatePasscodeInput enforces pin6 and birth_year rules", () => {
  assert.deepEqual(validatePasscodeInput("pin6", "042918"), { ok: true, value: "042918" });
  for (const badPin of ["12345", "1234567", "12345a", " 123456", "١٢٣٤٥٦", "", null]) {
    assert.equal(
      validatePasscodeInput("pin6", badPin).ok,
      false,
      `pin6 should reject ${String(badPin)}`,
    );
  }

  assert.deepEqual(validatePasscodeInput("birth_year", "1900", 2026), { ok: true, value: "1900" });
  assert.deepEqual(validatePasscodeInput("birth_year", "2026", 2026), { ok: true, value: "2026" });
  for (const badYear of ["1899", "2027", "99", "199a", "", null]) {
    assert.equal(
      validatePasscodeInput("birth_year", badYear, 2026).ok,
      false,
      `birth_year should reject ${String(badYear)}`,
    );
  }

  assert.equal(validatePasscodeInput("unknown", "123456").ok, false);
});

test("lockout activates at 5 failures for 15 minutes and clears after expiry", () => {
  assert.equal(MAX_SHARE_PIN_ATTEMPTS, 5);
  assert.equal(SHARE_PIN_LOCKOUT_MS, 15 * 60 * 1000);

  const now = new Date("2026-12-26T12:00:00.000Z");
  assert.equal(isShareLocked(null, now), false);
  assert.equal(isShareLocked({ lockedUntil: null }, now), false);

  let failedAttempts = 0;
  let lockedUntil = null;
  for (let attempt = 1; attempt <= MAX_SHARE_PIN_ATTEMPTS; attempt += 1) {
    failedAttempts += 1;
    if (failedAttempts >= MAX_SHARE_PIN_ATTEMPTS) {
      lockedUntil = new Date(now.getTime() + SHARE_PIN_LOCKOUT_MS);
    }
  }
  assert.ok(lockedUntil !== null);
  assert.equal(isShareLocked({ lockedUntil }, now), true);
  assert.equal(
    isShareLocked({ lockedUntil }, new Date(now.getTime() + SHARE_PIN_LOCKOUT_MS - 1)),
    true,
  );
  assert.equal(
    isShareLocked({ lockedUntil }, new Date(now.getTime() + SHARE_PIN_LOCKOUT_MS)),
    false,
  );
});

test("unlock cookie signing, verification, expiry, tamper detection, and secret rotation", () => {
  const tokenHash = createHash("sha256").update("share-token-example").digest("hex");
  const currentSecret = "s".repeat(48);
  const previousSecret = "p".repeat(48);
  const nowMs = 1_700_000_000_000;
  const expiresAtMs = nowMs + 60_000;

  assert.equal(shareUnlockCookieName(tokenHash), `mc_share_unlock_${tokenHash.slice(0, 16)}`);

  const cookie = signShareUnlockCookie(tokenHash, currentSecret, expiresAtMs);
  assert.equal(verifyShareUnlockCookie(cookie, tokenHash, currentSecret, nowMs), true);

  // Expiry boundary.
  assert.equal(verifyShareUnlockCookie(cookie, tokenHash, currentSecret, expiresAtMs), false);
  assert.equal(verifyShareUnlockCookie(cookie, tokenHash, currentSecret, expiresAtMs + 1), false);

  // Tamper checks (tokenHash mismatch, signature flip, timestamp edit, malformed).
  assert.equal(verifyShareUnlockCookie(cookie, "f".repeat(64), currentSecret, nowMs), false);
  const [expPart, sigPart] = cookie.split(".");
  const tamperedSig = `${sigPart.slice(0, -1)}${sigPart.endsWith("A") ? "B" : "A"}`;
  assert.equal(
    verifyShareUnlockCookie(`${expPart}.${tamperedSig}`, tokenHash, currentSecret, nowMs),
    false,
  );
  assert.equal(
    verifyShareUnlockCookie(
      `${Number(expPart) + 1000}.${sigPart}`,
      tokenHash,
      currentSecret,
      nowMs,
    ),
    false,
  );
  assert.equal(verifyShareUnlockCookie("malformed", tokenHash, currentSecret, nowMs), false);
  assert.equal(verifyShareUnlockCookie(cookie, tokenHash, "", nowMs), false);

  // Secret rotation (T2.17): cookie signed with previousSecret verifies when rotated.
  const oldCookie = signShareUnlockCookie(tokenHash, previousSecret, expiresAtMs);
  assert.equal(verifyShareUnlockCookie(oldCookie, tokenHash, currentSecret, nowMs), false);
  assert.equal(
    verifyShareUnlockCookie(oldCookie, tokenHash, currentSecret, nowMs, previousSecret),
    true,
  );
});

test("maxViews enforcement logic handles unset, under-limit, at-limit, expired, and revoked", () => {
  const now = new Date("2026-12-26T12:00:00.000Z");
  const future = new Date("2026-12-27T12:00:00.000Z");
  const past = new Date("2026-12-25T12:00:00.000Z");

  assert.equal(
    canRecordShareView({ expiresAt: future, maxViews: null, viewCount: 500 }, now),
    true,
  );
  assert.equal(canRecordShareView({ expiresAt: future, maxViews: 3, viewCount: 0 }, now), true);
  assert.equal(canRecordShareView({ expiresAt: future, maxViews: 3, viewCount: 2 }, now), true);
  assert.equal(canRecordShareView({ expiresAt: future, maxViews: 3, viewCount: 3 }, now), false);
  assert.equal(canRecordShareView({ expiresAt: future, maxViews: 3, viewCount: 4 }, now), false);
  assert.equal(canRecordShareView({ expiresAt: past, maxViews: 3, viewCount: 0 }, now), false);
  assert.equal(
    canRecordShareView({ expiresAt: future, revokedAt: now, maxViews: 3, viewCount: 0 }, now),
    false,
  );
});

test("migration planner and runner hash missing tokenHash, unset raw token, and are idempotent", async () => {
  const legacyToken = "legacy-raw-share-token-0123456789";
  const expectedHash = createHash("sha256").update(legacyToken).digest("hex");

  assert.deepEqual(planShareTokenMigration({ _id: "1", token: legacyToken }), {
    needsUpdate: true,
    setTokenHash: expectedHash,
    unsetToken: true,
  });
  assert.deepEqual(
    planShareTokenMigration({ _id: "2", token: legacyToken, tokenHash: expectedHash }),
    { needsUpdate: true, unsetToken: true },
  );
  assert.deepEqual(planShareTokenMigration({ _id: "3", tokenHash: expectedHash }), {
    needsUpdate: false,
    unsetToken: false,
  });

  const store = [
    { _id: "doc1", token: legacyToken },
    { _id: "doc2", token: "other-raw-token", tokenHash: "preexisting-hash" },
    { _id: "doc3", tokenHash: "already-clean" },
  ];

  const mockCollection = {
    async find(filter) {
      if (filter.token && typeof filter.token === "object" && "$exists" in filter.token) {
        return store.filter((doc) => Object.hasOwn(doc, "token"));
      }
      return store;
    },
    async updateOne(filter, update) {
      const target = store.find((doc) => doc._id === filter._id);
      if (!target) return { matchedCount: 0, modifiedCount: 0 };
      const setObj = update.$set;
      if (setObj) Object.assign(target, setObj);
      const unsetObj = update.$unset;
      if (unsetObj) {
        for (const key of Object.keys(unsetObj)) {
          delete target[key];
        }
      }
      return { matchedCount: 1, modifiedCount: 1 };
    },
  };

  // Dry-run makes zero mutations.
  const dryRun = await migrateLegacyShareTokens(mockCollection, { apply: false });
  assert.equal(dryRun.mode, "dry-run");
  assert.equal(dryRun.scanned, 2);
  assert.equal(dryRun.needsUpdate, 2);
  assert.equal(dryRun.hashedMissing, 1);
  assert.equal(dryRun.unsetOnly, 1);
  assert.equal(dryRun.applied, 0);
  assert.equal(store[0].token, legacyToken);

  // Apply migrates and unsets raw tokens.
  const applied = await migrateLegacyShareTokens(mockCollection, { apply: true });
  assert.equal(applied.mode, "apply");
  assert.equal(applied.applied, 2);
  assert.equal(store[0].tokenHash, expectedHash);
  assert.equal(store[1].tokenHash, "preexisting-hash");
  assert.equal(
    store.some((doc) => Object.hasOwn(doc, "token")),
    false,
    "zero raw tokens may remain after migration",
  );

  // Second run is a clean no-op (idempotent).
  const rerun = await migrateLegacyShareTokens(mockCollection, { apply: true });
  assert.equal(rerun.scanned, 0);
  assert.equal(rerun.applied, 0);
});

test("watermark helpers and doctor packet watermark render on every PDF page", async () => {
  assert.equal(sanitizeWatermarkLabel("  Clinic\x07  Copy\n "), "Clinic Copy");
  assert.equal(sanitizeWatermarkLabel("   "), undefined);
  assert.equal(sanitizeWatermarkLabel("a".repeat(120))?.length, 80);

  const label = formatShareWatermark("2026-12-31T10:00:00.000Z");
  assert.equal(label, "Shared copy — expires 2026-12-31");
  assert.equal(
    formatShareWatermark("2026-12-31T10:00:00.000Z", "For Dr. Rao"),
    "For Dr. Rao — expires 2026-12-31",
  );

  const pdf = new jsPDF({ unit: "pt", format: "a4" });
  buildDoctorPacket(pdf, {
    createdAt: new Date("2026-12-26"),
    summary: "## Summary\n\nAll values reviewed.",
    labs: [
      {
        canonicalName: "Hemoglobin",
        test: "Hemoglobin",
        value: 13.5,
        unit: "g/dL",
        refMin: 12,
        refMax: 16,
        flag: "normal",
      },
    ],
    watermark: label,
  });
  const pages = await pdfPages(pdf.output("arraybuffer"));
  assert.ok(pages.length >= 2);
  for (const [index, text] of pages.entries()) {
    assert.ok(
      text.includes("Shared copy - expires 2026-12-31"),
      `watermark missing on page ${index + 1}`,
    );
  }
});

test("share page never renders PHI before checking PIN/lockout/view-limit gate", () => {
  const pageSource = readFileSync("src/app/share/[token]/page.tsx", "utf8");
  const metaIndex = pageSource.indexOf("readPublicShareMetadata");
  const readIndex = pageSource.indexOf("readPublicShare(");
  const gateIndex = pageSource.indexOf("<SharePinGate");
  assert.ok(metaIndex !== -1 && readIndex !== -1 && gateIndex !== -1);
  assert.ok(metaIndex < gateIndex, "metadata gate must precede SharePinGate");
  assert.ok(gateIndex < readIndex, "SharePinGate must short-circuit before readPublicShare");
});
