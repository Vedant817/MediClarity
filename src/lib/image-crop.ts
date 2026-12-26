// Manual crop geometry for photo uploads (ADR-0023 item 5, shipped
// slice 2026-12-26): pure rectangle math for drag-to-crop on the
// upload preview. Rendering (canvas drawImage crop) and pointer
// handling live in the upload page; everything testable without a DOM
// lives here, mirroring image-stitch.ts. Auto perspective warp stays
// deferred behind its ADR trigger (measured skew targets are not
// launch-blocking; a JS warp of multi-megapixel photos is a perf and
// correctness risk this slice deliberately avoids).

export type CropRect = { x: number; y: number; width: number; height: number };

export const MIN_CROP_EDGE_PX = 10;

/** Rectangle from two drag corners, in any drag direction. */
export function normalizeDrag(x0: number, y0: number, x1: number, y1: number): CropRect {
  return {
    x: Math.min(x0, x1),
    y: Math.min(y0, y1),
    width: Math.abs(x1 - x0),
    height: Math.abs(y1 - y0),
  };
}

/**
 * Clamp a candidate rect into the source image, rounding outward
 * bounds inward. Returns null when the surviving region is smaller
 * than minEdge on either axis (a sliver crop is a mis-drag, not intent).
 */
export function clampCropRect(
  rect: CropRect,
  sourceWidth: number,
  sourceHeight: number,
  minEdge: number = MIN_CROP_EDGE_PX,
): CropRect | null {
  if (!(sourceWidth > 0) || !(sourceHeight > 0)) return null;
  const x0 = Math.max(0, Math.min(Math.floor(rect.x), sourceWidth - 1));
  const y0 = Math.max(0, Math.min(Math.floor(rect.y), sourceHeight - 1));
  const x1 = Math.max(x0, Math.min(Math.ceil(rect.x + rect.width), sourceWidth));
  const y1 = Math.max(y0, Math.min(Math.ceil(rect.y + rect.height), sourceHeight));
  const width = x1 - x0;
  const height = y1 - y0;
  if (width < minEdge || height < minEdge) return null;
  return { x: x0, y: y0, width, height };
}

/** Map a rect from displayed CSS pixels to source pixels (per-axis scale). */
export function displayRectToSource(
  rect: CropRect,
  displayWidth: number,
  displayHeight: number,
  sourceWidth: number,
  sourceHeight: number,
): CropRect {
  const sx = sourceWidth / displayWidth;
  const sy = sourceHeight / displayHeight;
  return {
    x: rect.x * sx,
    y: rect.y * sy,
    width: rect.width * sx,
    height: rect.height * sy,
  };
}

/** Inverse of displayRectToSource, for rendering the stored crop overlay. */
export function sourceRectToDisplay(
  rect: CropRect,
  displayWidth: number,
  displayHeight: number,
  sourceWidth: number,
  sourceHeight: number,
): CropRect {
  const sx = displayWidth / sourceWidth;
  const sy = displayHeight / sourceHeight;
  return {
    x: rect.x * sx,
    y: rect.y * sy,
    width: rect.width * sx,
    height: rect.height * sy,
  };
}
