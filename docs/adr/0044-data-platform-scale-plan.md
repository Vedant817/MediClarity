# ADR-0044: Data Platform Scale Plan (MongoDB vs PostgreSQL Migration)

- **Status:** Accepted
- **Date:** 2026-12-28
- **Refs:** T9.3, P9

## Context

MediClarity runs on MongoDB/Mongoose today with 36 models, application-level AES-256-GCM envelope encryption (`T2.3`/`T2.4`), strict `tenantRepos`/`systemRepos` isolation (`T2.2`), append-only hash-chained audit logs (`T2.14`), and 180+ real-MongoDB integration tests (`tests/integration/`). Playbook T9.3 asks for an explicit scale decision comparing staying on MongoDB (with a clear scaling playbook) versus migrating to PostgreSQL.

## Decision

**Stay on MongoDB** for pre-release, launch, and early B2B growth, and follow this tiered scaling plan:

1. **Tier 0 (Current — ₹0 pre-release to ~10k reports/mo):** Single replica-set cluster (India region `ap-south-1` / `centralindia` for real PHI per `T9.6`). Compound indexes lead with tenant scope (`{ userId: 1, ... }` / future `{ orgId: 1, ... }`). `LabResult.value`, `unit`, `flag`, `canonicalName`, `date` remain plaintext for indexed trend queries; free-text PHI/OCR/summaries stay envelope-encrypted (ADR-0034).
2. **Tier 1 (10k–250k reports/mo):** Dedicated replica set with secondary reads for analytics/exports, WiredTiger cache sized to hold hot indexes + recent 90-day `labresults`/`reports` working set, explicit connection pool bounds (`maxPoolSize`), archival/tiering of cold OCR text to India-region S3 (keeping only hashes + pointers in MongoDB), and per-tenant read/write quotas (`src/lib/org-quotas.ts`, `src/server/scale/admission.ts`).
3. **Tier 2 (250k–2M+ reports/mo):** Range/hashed sharding on `{ orgId: 1, _id: 1 }` across tenant-isolated shards (matching data residency cells `IN` / `EU` / `US` in `src/server/scale/residency.ts`), regional clusters for cross-border residency compliance, and dedicated audit-log collection/cluster with insert-only role + daily immutable WORM chain-head export (`HA-011`).

## Alternatives Considered

- **Immediate migration to PostgreSQL (with RLS + pgvector):**
  - _Pros:_ native row-level security, mature ACID multi-table transactions, strong SQL analytics, `pgvector` embeddings without a separate store.
  - _Cons:_ rewriting 36 Mongoose models, `tenantRepos`, envelope-encryption hooks, backup/restore scripts, 180 integration tests, and running dual-write migration during pre-revenue launch carries massive defect and velocity cost with zero user-visible gain today.

## Revisit Triggers (Explicit Thresholds to Re-Evaluate Postgres)

Re-open this ADR only if **any** of the following becomes true:

1. Sustained hot working set exceeds **5 TB** or total `labresults` rows exceed **100M** with p99 tenant query latency exceeding **150 ms** despite proper `{ orgId: 1, ... }` indexing and Tier-1 sizing.
2. Core product workflows require complex cross-collection relational joins or multi-entity ACID transactions beyond what optimistic single-document updates + compensating jobs handle cleanly.
3. Enterprise B2B/compliance buyers mandate database-engine-level RLS or SQL-native BI warehouse access directly against the OLTP store.

## Consequences

- Zero rewrite churn ahead of launch; existing `tenantRepos`, encryption hooks, backups, and 180 integration tests remain the single trusted path.
- Any new index, collection, or shard-prone write path must keep tenant ID (`userId` or `orgId`) as the leading key and avoid unbounded embedded arrays.
