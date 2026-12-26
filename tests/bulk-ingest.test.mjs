import test from "node:test";
import assert from "node:assert/strict";
import { runBulkIngestBatch } from "../src/lib/bulk-ingest.ts";
import { planQuotaReconciliation } from "../scripts/ops/reconcile-quotas.ts";

test("bulk ingest enforces concurrency, deduplicates keys, and isolates failures", async () => {
  let active = 0;
  let peak = 0;
  const summary = await runBulkIngestBatch(
    [
      { idempotencyKey: "k1", documentUrl: "https://example.com/1.pdf" },
      { idempotencyKey: "k1", documentUrl: "https://example.com/1-dup.pdf" },
      { idempotencyKey: "k2", documentUrl: "https://example.com/2.pdf" },
      { idempotencyKey: "k3", documentUrl: "https://example.com/3.pdf" },
      { idempotencyKey: "   ", documentUrl: "https://example.com/missing.pdf" },
    ],
    async (item) => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 15));
      active -= 1;
      if (item.idempotencyKey === "k2") {
        throw Object.assign(new Error("boom"), { code: "BAD_PDF" });
      }
      return { ok: true };
    },
    { concurrency: 2 },
  );
  assert.equal(summary.total, 5);
  assert.equal(summary.succeeded, 2);
  assert.equal(summary.duplicates, 1);
  assert.equal(summary.failed, 2);
  assert.ok(peak <= 2);
  assert.equal(summary.results[2].errorCode, "BAD_PDF");
  assert.equal(summary.results[4].errorCode, "MISSING_IDEMPOTENCY_KEY");
});

test("reconcile-quotas plans removal only for expired reservations with no saved report", () => {
  const now = Date.parse("2026-12-26T12:00:00Z");
  const plans = planQuotaReconciliation(
    [
      {
        _id: "q1",
        userId: "u1",
        month: "2026-12",
        used: 1,
        pending: [
          { reportId: "stale_1", expiresAt: "2026-12-26T10:00:00Z" },
          { reportId: "saved_1", expiresAt: "2026-12-26T10:00:00Z" },
          { reportId: "live_1", expiresAt: "2026-12-26T13:00:00Z" },
        ],
      },
    ],
    new Set(["saved_1"]),
    now,
  );
  assert.equal(plans.length, 1);
  assert.deepEqual(
    plans[0].staleEntries.map((e) => e.reportId),
    ["stale_1"],
  );
  assert.equal(plans[0].activePendingCount, 2);
});
