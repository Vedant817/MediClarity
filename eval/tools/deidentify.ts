import sharp from "sharp";
import { createHash } from "node:crypto";
import { z } from "zod";
import { findAnalyteByName } from "../../src/lib/analyte-table.ts";

const dimension = z.number().int().positive().max(16000);
const manifest = z.object({
  sourceSha256: z.string().regex(/^[a-f0-9]{64}$/),
  width: dimension,
  height: dimension,
  reportDate: z.string().optional(),
  regions: z
    .array(
      z.object({
        kind: z.enum(["measurement", "age", "dob", "private"]),
        reviewed: z.boolean().default(false),
        text: z.string().max(512).default(""),
        x: z.number().int().nonnegative(),
        y: z.number().int().nonnegative(),
        width: dimension,
        height: dimension,
      }),
    )
    .max(1500),
});

function iso(value?: string) {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return;
  const date = new Date(value);
  if (Number.isFinite(date.valueOf()) && date.toISOString().startsWith(value)) return date;
}

function ageBand(kind: string, text: string, reportDate?: string) {
  const dob = iso(text),
    at = iso(reportDate);
  let age = kind === "age" && /^(0|[1-9]\d{0,2})$/.test(text) ? Number(text) : -1;
  if (kind === "dob" && dob && at && dob <= at) {
    age =
      at.getUTCFullYear() -
      dob.getUTCFullYear() -
      Number(at.toISOString().slice(5, 10) < dob.toISOString().slice(5, 10));
  }
  if (age < 0 || age > 120) return;
  const start = Math.floor(age / 10) * 10;
  return age >= 80 ? "80+" : start + "–" + (start + 9);
}

// No OCR free text passes through. Unknown names and unsupported units stay masked.
function measurement(text: string) {
  const m =
    /^(.{1,90}?) +(-?\d{1,6}(?:\.\d{1,5})?)(?: +(mg\/dL|g\/dL|mmol\/L|µg\/dL|%|U\/L|mIU\/L|ng\/mL|fL|pg|g\/L))?$/.exec(
      text.trim(),
    );
  if (!m || !findAnalyteByName(m[1])) return;
  return { test: m[1], value: m[2], unit: m[3] ?? null };
}

export async function deidentify(input: Buffer, source: unknown) {
  const parsed = manifest.safeParse(source);
  if (!parsed.success || input.length > 16 * 1024 * 1024)
    throw new Error("Invalid page or OCR manifest");
  const { width, height, regions, reportDate } = parsed.data;
  if (createHash("sha256").update(input).digest("hex") !== parsed.data.sourceSha256)
    throw new Error("OCR source mismatch");
  if (regions.some((r) => r.x + r.width > width || r.y + r.height > height))
    throw new Error("Region outside page");
  if (input[0] !== 137 && input[0] !== 255) throw new Error("Use a PNG or JPEG");
  const page = sharp(input, { limitInputPixels: 24000000, failOn: "warning" });
  const meta = await page.metadata();
  if (
    !["png", "jpeg"].includes(meta.format) ||
    meta.width !== width ||
    meta.height !== height ||
    (meta.orientation ?? 1) !== 1 ||
    (meta.pages ?? 1) !== 1
  )
    throw new Error("Check page dimensions and orientation");
  const pixels = await page.flatten({ background: "white" }).toColourspace("srgb").raw().toBuffer();
  if (pixels.length !== width * height * 3) throw new Error("Unexpected color layout");
  const masked = Buffer.alloc(pixels.length);
  const rows = [];
  const bands = new Set<string>();
  for (const r of regions) {
    if (!r.reviewed) continue;
    const band = ageBand(r.kind, r.text, reportDate);
    if (band) bands.add(band);
    if (r.kind !== "measurement") continue;
    const row = measurement(r.text);
    if (
      !row ||
      regions.some(
        (o) =>
          o !== r &&
          o.x < r.x + r.width &&
          r.x < o.x + o.width &&
          o.y < r.y + r.height &&
          r.y < o.y + o.height,
      )
    )
      continue;
    for (let y = r.y; y < r.y + r.height; y++) {
      const from = (y * width + r.x) * 3;
      pixels.copy(masked, from, from, from + r.width * 3);
    }
    rows.push(row);
  }
  const png = await sharp(masked, { raw: { width, height, channels: 3 } })
    .png()
    .toBuffer();
  return { png, rows, ageBand: bands.size === 1 ? [...bands][0] : null };
}
