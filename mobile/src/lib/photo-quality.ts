// U01 capture-quality signals from picker metadata (no pixel access
// is available without a native decoder dependency). Longest-side
// resolution and bytes-per-pixel are real, honest proxies: a tiny or
// heavily compressed photo usually means small text will not survive
// OCR. Warnings are advisory only — the user can always upload anyway
// and review uncertain rows afterwards (C05).

export type PhotoInfo = {
  width?: number | null;
  height?: number | null;
  fileSize?: number | null;
};

export function assessPhotoQuality(info: PhotoInfo): string[] {
  const warnings: string[] = [];
  const width = info.width ?? 0;
  const height = info.height ?? 0;
  const longest = Math.max(width, height);
  if (longest > 0 && longest < 1400) {
    warnings.push(
      "This photo is low resolution — move closer so the text stays readable, or retake it.",
    );
  }
  const pixels = width * height;
  if (pixels > 0 && typeof info.fileSize === "number" && info.fileSize > 0) {
    // Ordinary JPEG photos land around 0.2–0.5 bytes/pixel; below
    // ~0.12 the file was compressed hard enough that small print is
    // unlikely to survive reading.
    if (info.fileSize / pixels < 0.12) {
      warnings.push(
        "This photo looks heavily compressed — retaking in brighter, steadier light may read better. You can still upload it.",
      );
    }
  }
  return warnings;
}
