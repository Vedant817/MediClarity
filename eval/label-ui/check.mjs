import { chromium } from "@playwright/test";
import { mkdtemp, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { tmpdir } from "node:os";
import sharp from "sharp";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import assert from "node:assert/strict";
import { generate } from "./review.mjs";

const dir = await mkdtemp(join(tmpdir(), "mc-review-synthetic-"));
const img = join(dir, "sample.png"),
  source = join(dir, "manifest.json");
await sharp(
  Buffer.from(
    '<svg width="500" height="260" xmlns="http://www.w3.org/2000/svg"><rect width="500" height="260" fill="white"/><g font-family="Arial" font-size="24"><text x="24" y="44">SYNTHETIC IDENTIFIER</text><text x="24" y="111">Glucose 87 mg/dL</text><text x="24" y="169">Glucose 89 mg/dL</text></g></svg>',
  ),
)
  .png()
  .toFile(img);
const sourceSha256 = createHash("sha256")
  .update(await readFile(img))
  .digest("hex");
await writeFile(
  source,
  JSON.stringify({
    sourceSha256,
    width: 500,
    height: 260,
    regions: [
      { x: 0, y: 0, width: 500, height: 60, kind: "private" },
      ...[87, 89].map((value, i) => ({
        x: 15,
        y: 80 + i * 58,
        width: 255,
        height: 43,
        kind: "measurement",
        reviewed: true,
        text: "Glucose " + value + " mg/dL",
      })),
    ],
  }),
);
await generate(img, source, dir);
const browser = await chromium.launch({ channel: "chrome" });
try {
  for (const width of [390, 1150]) {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    const urls = [];
    page.on("request", (r) => urls.push(r.url()));
    await page.goto(pathToFileURL(join(dir, "review.html")).href);
    const button = page.locator("button"),
      output = page.locator("textarea");
    assert.ok(await button.isDisabled());
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.screenshot({ path: join(dir, width + ".png"), fullPage: true });
    await page.locator("[name=omit]").last().check();
    await page.locator("#verified").check();
    await button.click();
    const labels = JSON.parse(await output.inputValue());
    assert.deepEqual(labels.ground_truth.analytes, [
      { test: "Glucose", value: 87, unit: "mg/dL", refMin: null, refMax: null, flag: "unknown" },
    ]);
    await page.locator("[name=value]").first().fill("86");
    assert.ok((await output.isHidden()) && (await button.isDisabled()));
    await page.locator("#verified").check();
    await button.click();
    assert.equal(JSON.parse(await output.inputValue()).ground_truth.analytes[0].value, 86);
    assert.deepEqual(
      urls.filter((url) => !url.startsWith("file:")),
      [],
    );
    console.log(width, "review, correction, exclusion, reapproval and offline check passed");
    await page.close();
  }
  console.log(dir);
} finally {
  await browser.close();
}
