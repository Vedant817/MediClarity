# 0033. Recovery for interrupted uploads and corrections

Accepted locally, 2026-12-26.

## Context

The local standalone MongoDB integration environment cannot use multi-document transactions. A crash after reserving a free slot could exhaust the monthly quota. A history record could appear before the measurement changed.

## Decision

Reserve a free slot with the preallocated report ID and a 30-minute lease in the same atomic counter update. Renew before saving. Finalize on success and return an unused slot only when its reservation is still present. When reading or reserving this month's quota, reconcile expired entries against reports for the same user. Match the observed expiry so a concurrent renewal wins safely.

Insert pending correction history and atomically save its ID alongside the updated measurement under optimistic concurrency. Hide pending entries across history, exports and counts. Confirm after save, or repair on the next owned detail read or edit. A failed confirmation after save must not invite a duplicate edit.

## Alternatives and trade-offs

Replica-set transactions simplify atomicity but exclude standalone deployments. Embedded history would grow without a bound. Lazy recovery adds a lookup and delays visibility after a crash. Thirty minutes bounds free-slot recovery while allowing for a long OCR call. A pause longer than the renewed lease during persistence remains a limitation.

## Drawbacks and reversal

Existing anonymous counter leaks cannot be inferred safely. Historical month markers, abandoned corrections, paid credits and partially written reports need separate reconciliation. A pending edit that never reached the lab remains hidden until erasure. Keep the pending filters when rolling back writers, otherwise incomplete entries become visible. No deployed migration was run.
