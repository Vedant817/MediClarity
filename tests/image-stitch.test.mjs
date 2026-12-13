// Goal 5/7 multi-photo stitch layout: pure geometry checks.
import { test } from "node:test";
import assert from "node:assert/strict";
import { computeStitchLayout } from "../src/lib/image-stitch.ts";

test("single image: no gap, scaled to target width", () => {
  const layout = computeStitchLayout([{ width: 3200, height: 2400 }]);
  assert.equal(layout.width, 1600);
  assert.equal(layout.height, 1200);
  assert.deepEqual(layout.placements, [{ x: 0, y: 0, w: 1600, h: 1200 }]);
});

test("multiple images stack with gaps and per-image offsets", () => {
  const layout = computeStitchLayout([
    { width: 800, height: 1000 },
    { width: 1600, height: 1200 },
    { width: 3200, height: 1600 },
  ]);
  // img1: scale 1 (800<=1600) h=1000; img2: scale 1 h=1200; img3: scale 0.5 h=800
  assert.equal(layout.placements[0].y, 0);
  assert.equal(layout.placements[1].y, 1000 + 24);
  assert.equal(layout.placements[2].y, 1000 + 24 + 1200 + 24);
  assert.equal(layout.placements[2].h, 800);
  assert.equal(layout.height, 1000 + 24 + 1200 + 24 + 800);
  assert.equal(layout.width, 1600);
});

test("small images are never upscaled beyond native width placement", () => {
  const layout = computeStitchLayout([{ width: 400, height: 300 }]);
  assert.equal(layout.placements[0].w, 400);
  assert.equal(layout.height, 300);
});

test("empty input throws", () => {
  assert.throws(() => computeStitchLayout([]), /At least one image/);
});

test("caps: too many photos and excessive total height throw actionable errors", () => {
  assert.throws(
    () => computeStitchLayout(Array.from({ length: 11 }, () => ({ width: 800, height: 1000 }))),
    /up to 10 photos/,
  );
  assert.throws(() => computeStitchLayout([{ width: 800, height: 30000 }]), /too tall to stitch/);
});
