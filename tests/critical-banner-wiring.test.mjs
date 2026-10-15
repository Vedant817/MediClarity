// P4 — pins the critical-value banner to every surface that shows a lab value.
//
// The classifier has its own tests (tests/critical-values.test.mjs). This file
// guards the other half of the feature: that the classifier is actually
// reachable from the surfaces a patient reads. A safety rule that no component
// calls is a rule that never fires, and that failure mode leaves no trace in
// the classifier's own tests.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

function read(path) {
  return readFileSync(path, "utf8");
}

const banner = read("src/components/CriticalValuesBanner.tsx");
const reportsPage = read("src/app/(app)/dashboard/reports/page.tsx");
const sharePage = read("src/app/share/[token]/page.tsx");
const shareLib = read("src/lib/share.ts");

test("banner delegates escalation copy to the deterministic classifier", () => {
  assert.match(banner, /import \{ criticalValueDecision \} from "@\/lib\/critical-values"/);
  assert.match(banner, /criticalValueDecision\(name, value, lab\.unit \?\? null\)/);
  // It must never write its own reassurance or invent a threshold.
  assert.doesNotMatch(banner, /[\d.]\s*[<>]=?\s*/);
});

test("reports page renders the banner above the lab table", () => {
  assert.match(
    reportsPage,
    /import CriticalValuesBanner from "@\/components\/CriticalValuesBanner"/,
  );
  assert.match(reportsPage, /<CriticalValuesBanner labs=\{selectedReport\.labs \?\? \[\]\} \/>/);
  // The banner must come before the table, not after it.
  const bannerAt = reportsPage.indexOf("<CriticalValuesBanner");
  const tableAt = reportsPage.indexOf('value="labs"');
  assert.ok(bannerAt > tableAt, "banner should render inside the labs tab");
});

test("share page renders the banner for the recipient", () => {
  assert.match(sharePage, /import CriticalValuesBanner from "@\/components\/CriticalValuesBanner"/);
  assert.match(sharePage, /<CriticalValuesBanner labs=\{data\.labs\} \/>/);
});

test("share payload carries value + unit so the classifier can run", () => {
  // Without these two fields the banner would receive a name and a flag only,
  // and a critical value would silently lose its escalation on the share page.
  assert.match(shareLib, /value: lab\.value/);
  assert.match(shareLib, /unit: lab\.unit/);
});
