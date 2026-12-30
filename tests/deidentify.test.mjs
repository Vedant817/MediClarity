import { test } from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import { createHash } from "node:crypto";
import { deidentify } from "../eval/tools/deidentify.ts";
import { generate } from "../eval/label-ui/review.mjs";
import { mkdtemp, writeFile, readFile, unlink, rmdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const input = await sharp({ create: { width: 120, height: 120, channels: 3, background: "white" } })
  .withMetadata()
  .png()
  .toBuffer();
const box = (y, text, kind = "private") => ({
  x: 10,
  y,
  width: 100,
  height: 8,
  reviewed: true,
  kind,
  text,
});
const doc = {
  sourceSha256: createHash("sha256").update(input).digest("hex"),
  width: 120,
  height: 120,
  reportDate: "2026-01-01",
  regions: [
    box(0, "Name SAMPLE"),
    box(10, "Dr SAMPLE"),
    box(20, "+91 0000000000"),
    box(30, "SAMPLE address"),
    box(40, "ID SAMPLE"),
    box(50, "QR/barcode"),
    box(60, "1987-04-03", "dob"),
    box(70, "Glucose 87 mg/dL", "measurement"),
    box(80, "SAMPLE 87 mg/dL", "measurement"),
    { ...box(90, "Glucose 90", "measurement"), reviewed: false },
  ],
};
test("only approved known measurement pixels survive, metadata stripped and DOB banded", async () => {
  const result = await deidentify(input, doc);
  assert.deepEqual(result.rows, [{ test: "Glucose", value: "87", unit: "mg/dL" }]);
  assert.equal(result.ageBand, "30–39");
  assert.equal((await sharp(result.png).metadata()).exif, undefined);
  const raw = await sharp(result.png).raw().toBuffer();
  for (let i = 0; i < raw.length; i++) {
    const x = Math.floor(i / 3) % 120,
      y = Math.floor(i / 360);
    assert.equal(raw[i], x >= 10 && x < 110 && y >= 70 && y < 78 ? 255 : 0);
  }
});
test("overlap suppresses the entire row and conflicting ages suppress the band", async () => {
  const masked = await deidentify(input, {
    ...doc,
    regions: [...doc.regions, box(76, "hidden"), box(105, "83", "age")],
  });
  assert.equal(masked.rows.length, 0);
  assert.equal(masked.ageBand, null);
  assert.equal(
    (await deidentify(input, { ...doc, regions: [box(0, "92", "age")] })).ageBand,
    "80+",
  );
});
test("bad dimensions, coordinates and undecodable pages fail closed", async () => {
  const swapped = await sharp(input).negate().png().toBuffer();
  await assert.rejects(deidentify(swapped, doc), /source mismatch/);
  await assert.rejects(deidentify(input, { ...doc, sourceSha256: undefined }));
  await assert.rejects(deidentify(input, { ...doc, width: 121 }));
  await assert.rejects(deidentify(input, { ...doc, regions: [box(118, "invalid")] }));
  await assert.rejects(deidentify(Buffer.from("bad"), doc));
});
test("development review contains no raw private text and cannot overwrite an existing page", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "mc-synthetic-"));
  const img = join(dir, "sample.png"),
    source = join(dir, "ocr.json"),
    out = join(dir, "review.html");
  const old = process.env.NODE_ENV;
  t.after(async () => {
    if (old === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = old;
    for (const path of [out, img, source]) await unlink(path).catch(() => {});
    await rmdir(dir);
  });
  await writeFile(img, input);
  await writeFile(source, JSON.stringify(doc));
  process.env.NODE_ENV = "production";
  await assert.rejects(generate(img, source, dir));
  process.env.NODE_ENV = "development";
  await assert.rejects(generate(img, source, process.cwd()));
  await generate(img, source, dir);
  const html = await readFile(out, "utf8");
  assert.doesNotMatch(html, /SAMPLE|1987-04-03|0000000000/);
  assert.match(html, /Glucose/);
  assert.match(html, /default-src 'none'/);
  await assert.rejects(generate(img, source, dir), { code: "EEXIST" });
});
