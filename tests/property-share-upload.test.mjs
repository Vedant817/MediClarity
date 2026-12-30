// Property tests for share-token validation and upload validation, from the
// fixed bugs "reject bad share tokens" (4433e76) and "upload validation checks
// both declared type and file signature" (T0.x upload hardening).
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import fc from "fast-check";

import { isValidShareToken } from "../src/lib/share-token.ts";
import {
  assertOwnedCloudinaryDocumentUrl,
  MAX_REPORT_BYTES,
  safeUploadFileName,
  validateReportFile,
} from "../src/lib/upload-security.ts";

const MAGIC = {
  "application/pdf": [0x25, 0x50, 0x44, 0x46, 0x2d],
  "image/jpeg": [0xff, 0xd8, 0xff],
  "image/png": [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
};
function magicFor(mime) {
  if (mime === "image/webp") return [0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50];
  return MAGIC[mime];
}

test("a share token is valid only in its exact base64url shape", () => {
  fc.assert(
    fc.property(fc.string({ maxLength: 60 }), (value) => {
      const valid = isValidShareToken(value);
      assert.equal(valid, /^[A-Za-z0-9_-]{43}$/.test(value));
      assert.equal(isValidShareToken(value), valid, "the predicate is stable");
    }),
    { numRuns: 300 },
  );
  // Non-strings never throw and are never valid.
  for (const value of [null, undefined, 42, {}, [], Buffer.from("x")]) {
    assert.equal(isValidShareToken(value), false);
  }
});

test("every 32-byte random token is valid, and standard base64 is not", () => {
  fc.assert(
    fc.property(fc.constant(null), () => {
      const base64url = randomBytes(32).toString("base64url");
      assert.equal(isValidShareToken(base64url), true);
      assert.equal(isValidShareToken(randomBytes(32).toString("base64")), false);
      assert.equal(isValidShareToken(`${base64url}A`), false);
      assert.equal(isValidShareToken(base64url.slice(0, -1)), false);
    }),
    { numRuns: 100 },
  );
});

test("upload file names are safe, bounded and idempotent", () => {
  fc.assert(
    fc.property(fc.string({ maxLength: 200 }), (name) => {
      const safe = safeUploadFileName(name);
      assert.match(safe, /^[A-Za-z0-9._-]{1,120}$/);
      assert.equal(safeUploadFileName(safe), safe);
    }),
    { numRuns: 300 },
  );
  assert.equal(safeUploadFileName("../../etc/passwd"), "passwd");
  assert.equal(safeUploadFileName("C:\\\\Users\\\\x\\\\report.pdf"), "report.pdf");
  assert.equal(safeUploadFileName(""), "medical-report");
  assert.match(safeUploadFileName("रिपोर्ट.pdf"), /^-+\.pdf$/);
});

test("a declared type alone never passes: the signature must match", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.constantFrom("application/pdf", "image/jpeg", "image/png", "image/webp"),
      fc.boolean(),
      fc.array(fc.integer({ min: 0, max: 255 }), { maxLength: 8 }),
      async (mime, valid, tail) => {
        const magic = magicFor(mime);
        const bytes = valid ? [...magic, ...tail] : [0x00, ...tail];
        const file = new File([new Uint8Array(bytes)], "report", { type: mime });
        if (valid) {
          assert.deepEqual(await validateReportFile(file), new Uint8Array(bytes));
        } else {
          await assert.rejects(() => validateReportFile(file), /do not match/);
        }
      },
    ),
    { numRuns: 100 },
  );
});

test("an unsupported type, an empty file and an oversized file are refused", async () => {
  await assert.rejects(
    () =>
      validateReportFile(new File([new Uint8Array([1, 2, 3])], "x.txt", { type: "text/plain" })),
    /Only PDF, JPEG, PNG, WebP, HEIC or HEIF/,
  );
  await assert.rejects(
    () => validateReportFile(new File([], "empty.pdf", { type: "application/pdf" })),
    /between 1 byte and 15 MB/,
  );
  const oversized = new File([new Uint8Array(MAX_REPORT_BYTES + 1)], "big.pdf", {
    type: "application/pdf",
  });
  await assert.rejects(() => validateReportFile(oversized), /between 1 byte and 15 MB/);
});

test("only this deployment's Cloudinary HTTPS URL is accepted", () => {
  const cloudName = process.env.CLOUDINARY_CLOUD_NAME;
  process.env.CLOUDINARY_CLOUD_NAME = "mediclarity-test";
  try {
    fc.assert(
      fc.property(
        fc.constantFrom(
          "https://res.cloudinary.com/mediclarity-test/raw/upload/report.pdf",
          "http://res.cloudinary.com/mediclarity-test/raw/upload/report.pdf",
          "https://res.cloudinary.com/other-cloud/raw/upload/report.pdf",
          "https://evil.example/mediclarity-test/report.pdf",
          "https://user:pass@res.cloudinary.com/mediclarity-test/report.pdf",
          "https://res.cloudinary.com:8443/mediclarity-test/report.pdf",
        ),
        (url) => {
          const allowed = url.startsWith("https://res.cloudinary.com/mediclarity-test/");
          if (allowed) {
            assert.equal(assertOwnedCloudinaryDocumentUrl(url).hostname, "res.cloudinary.com");
          } else {
            assert.throws(() => assertOwnedCloudinaryDocumentUrl(url));
          }
        },
      ),
      { numRuns: 20 },
    );
    for (const bad of [null, 42, "", "not a url"]) {
      assert.throws(() => assertOwnedCloudinaryDocumentUrl(bad));
    }
  } finally {
    if (cloudName === undefined) delete process.env.CLOUDINARY_CLOUD_NAME;
    else process.env.CLOUDINARY_CLOUD_NAME = cloudName;
  }
});
