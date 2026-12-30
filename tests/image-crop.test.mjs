// Manual-crop geometry (ADR-0023 item 5 shipped slice): drag
// normalization, clamping, and display<->source mapping. Pure math —
// the canvas/pointer half lives in the upload page.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  normalizeDrag,
  clampCropRect,
  displayRectToSource,
  sourceRectToDisplay,
  MIN_CROP_EDGE_PX,
} from "../src/lib/image-crop.ts";

test("normalizeDrag handles all four drag directions", () => {
  const expected = { x: 10, y: 20, width: 90, height: 80 };
  assert.deepEqual(normalizeDrag(10, 20, 100, 100), expected);
  assert.deepEqual(normalizeDrag(100, 100, 10, 20), expected);
  assert.deepEqual(normalizeDrag(100, 20, 10, 100), expected);
  assert.deepEqual(normalizeDrag(10, 100, 100, 20), expected);
});

test("normalizeDrag of a click (no drag) is zero-size", () => {
  assert.deepEqual(normalizeDrag(50, 50, 50, 50), { x: 50, y: 50, width: 0, height: 0 });
});

test("clampCropRect keeps in-bounds rects and truncates overhang", () => {
  assert.deepEqual(clampCropRect({ x: 10, y: 10, width: 50, height: 40 }, 200, 200), {
    x: 10,
    y: 10,
    width: 50,
    height: 40,
  });
  assert.deepEqual(clampCropRect({ x: 180, y: 190, width: 100, height: 100 }, 200, 200), {
    x: 180,
    y: 190,
    width: 20,
    height: 10,
  });
  assert.deepEqual(clampCropRect({ x: -30, y: -5, width: 80, height: 60 }, 200, 200), {
    x: 0,
    y: 0,
    width: 50,
    height: 55,
  });
});

test("clampCropRect rejects slivers and degenerate sources", () => {
  assert.equal(clampCropRect({ x: 0, y: 0, width: 5, height: 100 }, 200, 200), null);
  assert.equal(clampCropRect({ x: 0, y: 0, width: 100, height: 5 }, 200, 200), null);
  assert.equal(clampCropRect(normalizeDrag(30, 30, 30, 30), 200, 200), null);
  assert.equal(clampCropRect({ x: 0, y: 0, width: 100, height: 100 }, 0, 200), null);
  // Exactly at the minimum edge survives.
  assert.deepEqual(
    clampCropRect({ x: 0, y: 0, width: MIN_CROP_EDGE_PX, height: MIN_CROP_EDGE_PX }, 200, 200),
    { x: 0, y: 0, width: MIN_CROP_EDGE_PX, height: MIN_CROP_EDGE_PX },
  );
});

test("display<->source mapping scales per axis and round-trips", () => {
  const source = displayRectToSource(
    { x: 50, y: 70, width: 250, height: 350 },
    500,
    700,
    2000,
    2800,
  );
  assert.deepEqual(source, { x: 200, y: 280, width: 1000, height: 1400 });
  const back = sourceRectToDisplay(source, 500, 700, 2000, 2800);
  assert.deepEqual(back, { x: 50, y: 70, width: 250, height: 350 });
});

test("display mapping feeds clamp without drift at edges", () => {
  const source = displayRectToSource(
    { x: 480, y: 680, width: 100, height: 100 },
    500,
    700,
    2000,
    2800,
  );
  // Drag ran past the displayed corner: source rect overhangs and clamps.
  assert.deepEqual(clampCropRect(source, 2000, 2800), {
    x: 1920,
    y: 2720,
    width: 80,
    height: 80,
  });
});
