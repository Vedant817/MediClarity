// F05 pure feed mechanics: stable ordering (effective desc,
// recorded desc, id desc), undated last, exact-once keyset paging.
import test from "node:test";
import assert from "node:assert/strict";
import {
  decodeTimelineCursor,
  encodeTimelineCursor,
  paginateTimeline,
  sortTimelineEvents,
} from "../src/lib/timeline.ts";

function ev(id, effectiveDay, recordedAt) {
  return {
    id,
    kind: "report",
    title: id,
    effectiveDay,
    recordedAt,
    undated: !effectiveDay,
    source: { type: "report", id },
  };
}

test("same-day ties break by recorded instant, then by id descending", () => {
  const sorted = sortTimelineEvents([
    ev("report:b", "2026-01-01", "2026-01-02T00:00:00.000Z"),
    ev("report:a", "2026-01-01", "2026-01-02T00:00:00.000Z"),
    ev("report:c", "2026-01-01", "2026-01-03T00:00:00.000Z"),
    ev("report:z-undated", null, "2026-12-31T00:00:00.000Z"),
  ]);
  assert.deepEqual(
    sorted.map((e) => e.id),
    ["report:c", "report:b", "report:a", "report:z-undated"],
  );
});

test("paging enumerates exact-once and round-trips cursors", () => {
  const sorted = sortTimelineEvents([
    ev("report:1", "2026-03-01", "2026-03-01T00:00:00.000Z"),
    ev("report:2", "2026-02-01", "2026-02-01T00:00:00.000Z"),
    ev("report:3", null, "2026-01-01T00:00:00.000Z"),
    ev("report:4", "2026-04-01", "2026-04-01T00:00:00.000Z"),
  ]);
  const seen = [];
  let cursor = null;
  for (;;) {
    const { page, nextCursor, hasMore } = paginateTimeline(sorted, cursor, 2);
    seen.push(...page.map((e) => e.id));
    if (!hasMore) break;
    cursor = decodeTimelineCursor(nextCursor);
    assert.ok(cursor);
  }
  assert.deepEqual(
    seen,
    sorted.map((e) => e.id),
  );
  assert.equal(new Set(seen).size, 4);
});

test("cursor codec rejects garbage and malformed shapes", () => {
  assert.equal(decodeTimelineCursor("not-a-cursor"), null);
  assert.equal(decodeTimelineCursor(Buffer.from("{}").toString("base64url")), null);
  assert.equal(
    decodeTimelineCursor(
      Buffer.from(JSON.stringify({ g: 2, e: 0, r: 0, i: "x" })).toString("base64url"),
    ),
    null,
  );
  const good = encodeTimelineCursor(ev("report:1", "2026-01-01", "2026-01-01T00:00:00.000Z"));
  assert.deepEqual(decodeTimelineCursor(good), {
    g: 0,
    e: Date.parse("2026-01-01T00:00:00.000Z"),
    r: Date.parse("2026-01-01T00:00:00.000Z"),
    i: "report:1",
  });
});
