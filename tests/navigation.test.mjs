// P6 T6.1 — the `labs` setting hides the parked destinations, not their routes.
import assert from "node:assert/strict";
import { test } from "node:test";

import { mobileLinksFor, navGroupsFor, PARKED_HREFS } from "../src/lib/navigation.ts";

const ALL = navGroupsFor(true).flatMap((group) => group.links.map((link) => link.href));
const WEDGE = navGroupsFor(false).flatMap((group) => group.links.map((link) => link.href));

test("the wedge navigation hides every parked destination", () => {
  for (const href of PARKED_HREFS) {
    assert.ok(ALL.includes(href), `${href} must be reachable when labs are on`);
    assert.ok(!WEDGE.includes(href), `${href} must be hidden when labs are off`);
  }
  // The core record flow is always there.
  for (const href of [
    "/dashboard",
    "/dashboard/upload",
    "/dashboard/reports",
    "/dashboard/trends",
    "/dashboard/reminders",
  ]) {
    assert.ok(WEDGE.includes(href), href);
  }
});

test("the mobile bar drops voice unless labs are on", () => {
  assert.ok(mobileLinksFor(true).some((link) => link.href === "/dashboard/voice"));
  assert.ok(!mobileLinksFor(false).some((link) => link.href === "/dashboard/voice"));
  assert.equal(mobileLinksFor(false).length, 4);
  assert.equal(mobileLinksFor(true).length, 5);
});

test("no destination is duplicated and every group is non-empty", () => {
  for (const labs of [true, false]) {
    const groups = navGroupsFor(labs);
    const hrefs = groups.flatMap((group) => group.links.map((link) => link.href));
    assert.equal(new Set(hrefs).size, hrefs.length, "duplicate destination");
    for (const group of groups) assert.ok(group.links.length > 0, group.label);
  }
});
