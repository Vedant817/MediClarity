// Properties of the report catalog: consistent indexes, true date order, and
// exactly one FIRST-EVER / MOST RECENT label.
import assert from "node:assert/strict";
import { test } from "node:test";
import fc from "fast-check";

import { buildReportCatalog, selectReports } from "../src/lib/record-retrieval.ts";

const day = (min, max) => fc.date({ noInvalidDate: true, min: new Date(min), max: new Date(max) });
const report = fc.record({
  id: fc.uuid(),
  reportDate: fc.option(day("2024-01-01", "2026-12-31"), { nil: null }),
  createdAt: day("2024-01-01", "2026-12-31"),
});

test("indexes are complementary and the count is preserved", () => {
  fc.assert(
    fc.property(fc.array(report, { maxLength: 12 }), (reports) => {
      const catalog = buildReportCatalog(reports);
      assert.equal(catalog.length, reports.length);
      for (const entry of catalog) {
        assert.equal(entry.indexFromOldest + entry.indexFromNewest, entry.total + 1);
        assert.ok(entry.indexFromOldest >= 1 && entry.indexFromNewest >= 1);
        assert.ok(reports.some((item) => item.id === entry.id));
      }
    }),
    { numRuns: 200 },
  );
});

test("the order is the report date, falling back to upload date", () => {
  fc.assert(
    fc.property(fc.array(report, { minLength: 1, maxLength: 12 }), (reports) => {
      const catalog = buildReportCatalog(reports);
      for (let index = 1; index < catalog.length; index += 1) {
        assert.ok(catalog[index - 1].date <= catalog[index].date);
      }
      const newest = catalog[catalog.length - 1];
      const expectedNewest = [...reports].sort((a, b) => {
        const da = (a.reportDate ?? a.createdAt).toISOString().slice(0, 10);
        const db = (b.reportDate ?? b.createdAt).toISOString().slice(0, 10);
        return da.localeCompare(db) || a.id.localeCompare(b.id);
      });
      assert.equal(newest.id, expectedNewest[expectedNewest.length - 1].id);
    }),
    { numRuns: 200 },
  );
});

test("labels are exact and unique", () => {
  fc.assert(
    fc.property(fc.array(report, { minLength: 1, maxLength: 12 }), (reports) => {
      const catalog = buildReportCatalog(reports);
      const total = catalog.length;
      assert.equal(catalog[0].label, total === 1 ? "ONLY REPORT" : "FIRST-EVER");
      assert.equal(catalog[total - 1].label, total === 1 ? "ONLY REPORT" : "MOST RECENT");
      if (total > 2) assert.equal(catalog[total - 2].label, "SECOND MOST RECENT");
      assert.equal(new Set(catalog.map((entry) => entry.label)).size, catalog.length);
      // The most recent selection is that report.
      const latest = selectReports(catalog, {
        scope: { type: "latest" },
        compare: false,
        includeLabHistory: false,
      });
      assert.equal(latest[0].id, catalog[total - 1].id);
    }),
    { numRuns: 200 },
  );
});
