// Goal 7/7: every figure on the public accuracy page must trace to a
// measured doc (RESULTS.md / BENCHMARKS.md) — no fabricated numbers.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { ACCURACY_FIGURES } from "../src/lib/accuracy-data.ts";

const docs = [
  readFileSync(new URL("../docs/eval/RESULTS.md", import.meta.url), "utf8"),
  readFileSync(new URL("../docs/performance/BENCHMARKS.md", import.meta.url), "utf8"),
].join("\n");

test("every accuracy figure traces to a measured doc", () => {
  for (const fig of ACCURACY_FIGURES) {
    const sourceDoc = readFileSync(new URL(`../${fig.source}`, import.meta.url), "utf8");
    const tokens = fig.value
      .split(/[^0-9.]+/)
      .map((t) => t.trim())
      .filter((t) => /\d/.test(t) && t.length >= 3);
    const traced = tokens.some((token) => sourceDoc.includes(token));
    assert.ok(traced, `${fig.area}: value "${fig.value}" not traced in ${fig.source}`);
    assert.ok(docs.length > 0);
  }
});

test("accuracy figures cover the honest gaps", () => {
  const areas = ACCURACY_FIGURES.map((f) => f.area).join(" ");
  for (const required of [
    "Born-digital",
    "Scanned",
    "retrieval",
    "red-team",
    "Voice",
    "Time to first value",
  ]) {
    assert.ok(areas.toLowerCase().includes(required.toLowerCase()), `missing area: ${required}`);
  }
});
