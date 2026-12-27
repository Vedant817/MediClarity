# Disaster recovery plan & runbook (P9 T9.5)

**Status:** proposed plan. Owner: Vedant Mahajan (solo founder).
The numbers below are **proposed targets to validate**, not measured
results: no restore drill against a deployed stack has been run yet, so
no RPO/RTO figure in this document may be quoted as achieved (N9).
Existing today: the Mongo dump/restore scripts and their automated
round-trip test (see §2) — those are real, and are the seed of this plan.

## 1. Proposed objectives

| Objective                      | Proposed target  | Meaning                                                                                  |
| ------------------------------ | ---------------- | ---------------------------------------------------------------------------------------- |
| RPO (recovery point objective) | **≤ 15 minutes** | At most ~15 min of committed writes may be lost in a disaster                            |
| RTO (recovery time objective)  | **≤ 4 hours**    | Service restored (degraded is acceptable: read + async ingest) within 4 h of declaration |

To earn these numbers they must be measured: each quarterly drill (§6)
records the actual point-in-time restored (→ observed RPO) and the
wall-clock from declaration to healthy service (→ observed RTO). Until
the first drill, both stay labeled _proposed_ everywhere, including any
external material.

## 2. MongoDB backups (current primary store)

- **Managed continuous backup (preferred when hosted):** Atlas-style
  point-in-time recovery (PITR) with restore-to-minute; retention and
  the exact RPO it delivers are vendor-page facts to capture at
  procurement time (sourced, dated — same labelling discipline as
  `docs/ops/COST_MODEL.md`), never assumed.
- **Self-hosted:** the existing daily dump
  (`node --experimental-strip-types scripts/ops/backup.mjs <dir>`, cron)
  **plus oplog tailing** between dumps to approach the proposed 15-min
  RPO; dump-only implies RPO = 24 h and must be reported as such.
- Dumps are encrypted at rest with a backup key **separate** from the
  tenant DEK/KEK hierarchy (§5), stored outside the database host, and
  checksummed (the restore script already refuses tampered dumps).
- Restore (destructive; requires the `RESTORE` confirmation token):
  `node --experimental-strip-types scripts/ops/restore.mjs <dir> RESTORE`
  against a scratch instance first (drill), never straight over prod.

## 3. Postgres backups (if the T9.3 ADR chooses Postgres)

Not the current store; included so the plan survives either T9.3 outcome.
WAL archiving via **pgBackRest or WAL-G** to the object store (§4) is
the path to PITR and the proposed ≤15-min RPO. Base backups on the same
cadence as Mongo dumps; WAL retention must exceed the base-backup
retention window or PITR silently degrades to dump-only RPO.

## 4. Object storage (S3-compatible, India region)

- **Versioning ON** for every PHI bucket, with lifecycle rules decided
  before launch (versions are real PHI copies: retention/erasure policy
  must cover them — an erasure that leaves versions behind is not an
  erasure).
- **Replication within India:** cross-bucket replication to a second
  India zone/region (Mumbai + Hyderabad where the provider offers both)
  for the current `IN` cell only. PHI is never replicated to another
  residency cell for DR convenience; a second cell is a routing
  decision (`src/server/scale/residency.ts`), not a backup setting.
- Object restore is by version/prefix re-sync from the replica; the
  drill (§6) must verify object counts and checksums, not just the DB.

## 5. KMS key escrow — the warning that outranks everything above

Tenant data is envelope-encrypted: per-tenant DEKs wrapped by KMS-held
KEKs (Vault Transit / cloud KMS per `deploy/env/*.env.example`).

> **If the KMS key material is lost, the encrypted data is
> unrecoverable. Backups of ciphertext without their keys are not
> backups; they are debris. There is no support ticket that fixes this.**

Therefore, in order:

1. KEKs are escrowed under dual control (two named custodians when a
   second human exists; until then, sealed offline copies in two
   physical locations + the secret store), tested by actually
   unwrapping a sample DEK from escrow during each drill.
2. KMS deletion/rotation requires a waiting period and a second
   approver; rotation re-wraps DEKs, never orphans them.
3. Backup encryption keys (§2) are escrowed the same way, separately.
4. Losing an individual tenant DEK's wrap ≈ losing that tenant's data
   only — still a declared incident for that tenant, still documented.

Key custody is a human action (HA: real credentials): this plan defines
the procedure; creating the escrow is founder work, tracked in
`docs/agent/HUMAN_ACTIONS.md`.

## 6. Quarterly restore drill checklist

Run quarterly, on staging/scratch with synthetic data, timed end-to-end.
Record date, operator, and measured RPO/RTO in a drill log beside this
file; a drill that was not timed proves nothing.

- [ ] Declare the drill; start the clock (RTO measurement starts here).
- [ ] Restore DB from the latest backup taken **before** the drill
      window (PITR to a chosen timestamp for the RPO measurement).
- [ ] Restore/verify object storage: counts + checksum spot-checks
      against the replica (§4).
- [ ] Unwrap a sample DEK from **escrowed** KMS material (§5) and
      decrypt a sample document; verify the audit hash chain verifies
      end-to-end on the restored data.
- [ ] Boot the app against the restored stack; `/api/health` +
      `/api/status` green; one synthetic ingest completes.
- [ ] Stop the clock; record observed RPO (target timestamp vs last
      committed write) and RTO (declaration → healthy).
- [ ] File defects as findings (new task ids); re-run the failed step
      within two weeks. A drill with an open BLOCKER is a failed drill —
      say so; do not round it up to a pass.

## 7. Failure-mode notes

- **Backup job silently failing** is the most likely disaster here:
  alert on backup age > 24 h (dump cadence) or WAL lag > RPO, owned by
  the same monitoring as `docs/ops/SLO.md`.
- **Ransomware/corruption:** PITR to _before_ the corruption point is
  the reason RPO is measured to a timestamp, not just "latest backup".
- **Provider region loss:** with single-cell residency (§4), an India
  region loss = restore into the second India zone/region with routing
  flipped per `docs/ops/RELEASE_ENGINEERING.md`; PHI never leaves the
  cell, so recovery time may exceed the proposed RTO — record honestly.
- **Queue/cache loss (Valkey):** acceptable by design — queues replay
  from job records, caches rebuild; the drill verifies no committed
  report depends on cache state.
