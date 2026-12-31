// P4 — pins the critical-value banner to every surface that shows a lab value.
//
// The classifier has its own tests (tests/critical-values.test.mjs). This file
// guards the other half of the feature: that the classifier is actually
// reachable from the surfaces a patient reads. A safety rule that no component
// calls is a rule that never fires, and that failure mode leaves no trace in
// the classifier's own tests.
//
// These are source-level checks, which is weaker than rendering the components:
// they can see that a call site exists and where it sits, not that it renders.
// The behavioural half lives in tests/critical-values.test.mjs and
// tests/critical-banner-selection.test.mjs.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

function read(path) {
  return readFileSync(path, "utf8");
}

const banner = read("src/components/CriticalValuesBanner.tsx");
const selectLib = read("src/lib/critical-banner.ts");
const reportsPage = read("src/app/(app)/dashboard/reports/page.tsx");
const sharePage = read("src/app/share/[token]/page.tsx");
const shareLib = read("src/lib/share.ts");
const packet = read("src/lib/doctor-packet.ts");
const detailRoute = read("src/app/api/reports/[id]/route.ts");

test("banner delegates escalation copy to the deterministic classifier", () => {
  // The banner renders; the classifier decides. The decision path is asserted
  // end-to-end in tests/critical-banner-selection.test.mjs — this is the wiring.
  // Selection is computed SERVER-side (detail route + share RSC page);
  // the client component must not import the classifier chain at all.
  assert.doesNotMatch(banner, /selectCriticalLabs/);
  assert.doesNotMatch(banner, /critical-values/);
  assert.match(banner, /import \{[^}]*isCriticalLevel[^}]*\} from "@\/lib\/critical-level"/s);
  // The red/amber partition must come from the shared predicate, so a new
  // non-critical level (a specimen advisory) lands in the advisory list rather
  // than being rendered as an emergency or dropped.
  assert.match(banner, /isCriticalLevel/);
  assert.match(banner, /items\.filter\(\(row\) => isCriticalLevel\(row\.level\)\)/);
  // Thresholds must not be written at the call sites: only the classifier may
  // compare a value against a number.
  assert.doesNotMatch(banner, /(?:value|lab\.value)\s*[<>]=?\s*\d/);
  assert.doesNotMatch(selectLib, /(?:value|lab\.value)\s*[<>]=?\s*\d/);
  assert.match(
    selectLib,
    /import \{ criticalValueDecision, toFiniteNumber \} from "\.\/critical-values\.ts"/,
  );
  assert.match(
    selectLib,
    /criticalValueDecision\(name, value, lab\.unit \?\? null, \{[\s\S]*?labMarkedCritical: lab\.labMarkedCritical === true,[\s\S]*?\}\)/,
  );
});

test("reports page renders the banner above the tabs, not inside one", () => {
  assert.match(
    reportsPage,
    /import CriticalValuesBanner from "@\/components\/CriticalValuesBanner"/,
  );
  assert.match(
    reportsPage,
    /<CriticalValuesBanner items=\{selectedReport\.criticalLabs \?\? \[\]\} \/>/,
  );
  // The detail route computes the selection server-side from the same labs.
  assert.match(detailRoute, /import \{ selectCriticalLabs \} from "@\/lib\/critical-banner"/);
  assert.match(detailRoute, /criticalLabs = selectCriticalLabs\(labsWithCounts\)/);

  // The dialog opens on the Summary tab, so a banner inside the Labs tab is
  // invisible to a patient who never switches tabs. Assert it renders before
  // the tab list AND before the lab table.
  const bannerAt = reportsPage.indexOf("<CriticalValuesBanner");
  const tabsAt = reportsPage.indexOf("<Tabs");
  const tableAt = reportsPage.indexOf("<table");
  assert.ok(bannerAt > 0 && tabsAt > 0 && tableAt > 0, "expected banner, tabs and table");
  assert.ok(bannerAt < tabsAt, "banner must render above the tab list");
  assert.ok(bannerAt < tableAt, "banner must render before the lab table");
});

test("share page renders the banner and narrows what crosses to the client", () => {
  assert.match(sharePage, /import CriticalValuesBanner from "@\/components\/CriticalValuesBanner"/);
  // The share page is public: the prop must be a mapped, narrow object rather
  // than the raw lab documents (which carry the owner's userId and internals).
  assert.match(sharePage, /<CriticalValuesBanner\s+items=\{selectCriticalLabs\(/);
  assert.match(sharePage, /data\.labs\.map\(/);
  assert.doesNotMatch(sharePage, /<CriticalValuesBanner labs=/);
});

test("the share query projects the fields the recipient may see", () => {
  // Without a projection every future field added to LabResult is published to
  // anonymous share-link holders.
  // S02: the find now spreads the optional labIds selection filter after
  // the same reportId+ownerId scoping — the scope assertion stays.
  assert.match(
    shareLib,
    /LabResult\.find\(\{\s*reportId: share\.reportId,\s*userId: share\.ownerId,/,
  );
  assert.match(shareLib, /canonicalName: 1/);
  assert.doesNotMatch(shareLib, /userId: 1/);
  // An inclusion projection returns `_id` by default, so the share read must
  // exclude it explicitly: the recipient has no use for a database id.
  assert.match(shareLib, /_id: 0/);
  // The original-document storage URL and the internal ObjectId array have no
  // renderer on this page and must not cross to it.
  assert.match(shareLib, /fileUrl: 0/);
  assert.match(shareLib, /labResults: 0/);
});

test("the share page hands the banner only renderable fields", () => {
  // The old mapping forwarded String(lab._id) across the server/client
  // boundary. Keep it out: the banner falls back to a positional key.
  assert.doesNotMatch(sharePage, /_id: String\(lab\._id\)/);
  assert.doesNotMatch(sharePage, /key=\{String\(lab\._id\)\}/);
});

test("the doctor packet carries critical escalation copy", () => {
  assert.match(
    packet,
    /import \{[^}]*criticalValueDecision[^}]*toFiniteNumber[^}]*\} from "\.\/critical-values\.ts"/,
  );
  assert.match(packet, /Values that need prompt clinical attention/);
  assert.match(
    packet,
    /criticalValueDecision\(\s*lab\.canonicalName \|\| lab\.test,\s*numeric,\s*lab\.unit \?\? null,\s*\{[^}]*labMarkedCritical: lab\.labMarkedCritical === true,?[^}]*\},?\s*\)/,
  );
  // A packet must not render a value it could not read as if it were a number.
  assert.match(packet, /toFiniteNumber\(lab\.value\)/);
});
