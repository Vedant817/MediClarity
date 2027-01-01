// U01 (reliability plan §5.1): capture-quality warnings from photo
// metadata. Advisory only — upload is never blocked by a warning.
import test from "node:test";
import assert from "node:assert/strict";
import { assessPhotoQuality } from "../mobile/src/lib/photo-quality.ts";

test("a full-resolution, reasonably compressed photo has no warnings", () => {
  assert.deepEqual(assessPhotoQuality({ width: 3000, height: 4000, fileSize: 3_500_000 }), []);
});

test("low resolution warns to move closer", () => {
  const warnings = assessPhotoQuality({ width: 800, height: 1000, fileSize: 400_000 });
  assert.ok(
    warnings.some((w) => w.includes("low resolution")),
    warnings.join(" | "),
  );
});

test("heavy compression warns but stays advisory", () => {
  const warnings = assessPhotoQuality({ width: 3000, height: 4000, fileSize: 900_000 });
  assert.ok(
    warnings.some((w) => w.includes("compressed")),
    warnings.join(" | "),
  );
});

test("missing metadata yields no warnings (never invent a verdict)", () => {
  assert.deepEqual(assessPhotoQuality({}), []);
  assert.deepEqual(assessPhotoQuality({ width: null, height: null, fileSize: null }), []);
});
