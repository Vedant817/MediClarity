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
/** Caps keep the stitched canvas inside browser limits and the upload
 *  size cap (Tech recheck2): excess pages must upload separately. */
export const MAX_STITCH_IMAGES = 10;
export const MAX_STITCH_HEIGHT_PX = 20000;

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
  if (images.length > MAX_STITCH_IMAGES) {
    throw new Error(
      `Stitching supports up to ${MAX_STITCH_IMAGES} photos at once — please upload the rest as a second report.`,
    );
  }
  const placements: StitchPlacement[] = [];
  let y = 0;
  for (const img of images) {
    const scale = Math.min(1, targetWidth / img.width);
    const w = Math.round(img.width * scale);
    const h = Math.max(1, Math.round(img.height * scale));
    placements.push({ x: 0, y, w, h });
    y += h + gap;
  }
  if (y - gap > MAX_STITCH_HEIGHT_PX) {
    throw new Error(
      "These photos are too tall to stitch into one image — please upload them in two batches.",
    );
  }
  return { width: targetWidth, height: y - gap, placements };
}
