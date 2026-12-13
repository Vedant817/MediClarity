// Multi-photo stitch layout (Goal 5/7): pure geometry for stacking
// several page photos into one upload. Rendering lives in the upload
// page (canvas); this module is unit-tested without a DOM.

export type StitchSource = { width: number; height: number };
export type StitchPlacement = { x: number; y: number; w: number; h: number };
export type StitchLayout = {
  width: number;
  height: number;
  placements: StitchPlacement[];
};

export const STITCH_TARGET_WIDTH = 1600;
export const STITCH_GAP_PX = 24;

/**
 * Scale every image to `targetWidth` (never upscale beyond it) and
 * stack vertically with a white gap between pages. Returns the canvas
 * size and each image's placement.
 */
export function computeStitchLayout(
  images: StitchSource[],
  targetWidth = STITCH_TARGET_WIDTH,
  gap = STITCH_GAP_PX,
): StitchLayout {
  if (images.length === 0) throw new Error("At least one image is required to stitch");
  const placements: StitchPlacement[] = [];
  let y = 0;
  for (const img of images) {
    const scale = Math.min(1, targetWidth / img.width);
    const w = Math.round(img.width * scale);
    const h = Math.max(1, Math.round(img.height * scale));
    placements.push({ x: 0, y, w, h });
    y += h + gap;
  }
  return { width: targetWidth, height: y - gap, placements };
}
