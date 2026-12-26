// P7 T7.13: bounded bulk-ingest queue coordinator with per-item isolation.
// Enforces a concurrency cap, rejects oversized batches, deduplicates client
// idempotency keys within a batch, and never fails the whole batch on one bad item.
export interface BulkIngestItem {
  readonly idempotencyKey: string;
  readonly documentUrl: string;
}

export interface BulkIngestItemResult<T> {
  readonly idempotencyKey: string;
  readonly status: "succeeded" | "failed" | "duplicate_in_batch";
  readonly result?: T;
  readonly errorCode?: string;
}

export interface BulkIngestSummary<T> {
  readonly total: number;
  readonly succeeded: number;
  readonly failed: number;
  readonly duplicates: number;
  readonly results: ReadonlyArray<BulkIngestItemResult<T>>;
}

export const DEFAULT_BULK_CONCURRENCY = 4;
export const MAX_BULK_BATCH_SIZE = 100;

export async function runBulkIngestBatch<T>(
  items: readonly BulkIngestItem[],
  worker: (item: BulkIngestItem) => Promise<T>,
  options: { concurrency?: number; maxBatchSize?: number } = {},
): Promise<BulkIngestSummary<T>> {
  const maxBatchSize = options.maxBatchSize ?? MAX_BULK_BATCH_SIZE;
  if (items.length > maxBatchSize) {
    throw new Error(`Bulk batch exceeds maximum size of ${maxBatchSize} items`);
  }
  const requested =
    typeof options.concurrency === "number" && Number.isFinite(options.concurrency)
      ? Math.trunc(options.concurrency)
      : DEFAULT_BULK_CONCURRENCY;
  const concurrency = Math.max(1, Math.min(requested, items.length || 1));

  const results: Array<BulkIngestItemResult<T>> = new Array(items.length);
  const seenKeys = new Set<string>();
  const pendingIndices: number[] = [];

  for (let i = 0; i < items.length; i += 1) {
    const key = items[i].idempotencyKey.trim();
    if (!key) {
      results[i] = {
        idempotencyKey: "",
        status: "failed",
        errorCode: "MISSING_IDEMPOTENCY_KEY",
      };
      continue;
    }
    if (seenKeys.has(key)) {
      results[i] = { idempotencyKey: key, status: "duplicate_in_batch" };
      continue;
    }
    seenKeys.add(key);
    pendingIndices.push(i);
  }

  let cursor = 0;
  async function drain(): Promise<void> {
    while (cursor < pendingIndices.length) {
      const idx = pendingIndices[cursor];
      cursor += 1;
      const item = items[idx];
      try {
        const result = await worker(item);
        results[idx] = {
          idempotencyKey: item.idempotencyKey.trim(),
          status: "succeeded",
          result,
        };
      } catch (err) {
        const code =
          err && typeof err === "object" && "code" in err && typeof err.code === "string"
            ? err.code
            : "ITEM_FAILED";
        results[idx] = {
          idempotencyKey: item.idempotencyKey.trim(),
          status: "failed",
          errorCode: code,
        };
      }
    }
  }

  await Promise.all(Array.from({ length: concurrency }, () => drain()));

  let succeeded = 0;
  let failed = 0;
  let duplicates = 0;
  for (const r of results) {
    if (r.status === "succeeded") succeeded += 1;
    else if (r.status === "duplicate_in_batch") duplicates += 1;
    else failed += 1;
  }

  return { total: items.length, succeeded, failed, duplicates, results };
}
