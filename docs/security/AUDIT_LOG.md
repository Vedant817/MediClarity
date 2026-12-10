# Audit log and hash chain

_Last updated: 2026-12-10 (P6 T2.14). Code: `src/lib/audit-chain.ts`,
`src/lib/audit-log.ts`, `src/models/auditLog.ts`._

## What is recorded

Security-relevant events, one document per event: `view`, `share`,
`download`, `revoke`, `visualize`, `upload`, `ingest_complete`, `export_fhir`,
`erasure_requested`, `erasure_completed`, `api_key_created`,
`api_key_revoked`, `role_changed`, `consent_granted`, `consent_withdrawn`,
`admin_access`. `login` is Clerk-hosted, so Clerk's own audit trail owns it;
the product records what it can observe.

Metadata never carries PHI: resource ids, counts, prefixes, actions.

## The chain

Each event commits to the previous one:

```
hash = SHA-256(prevHash || canonicalJSON({scope, seq, action, actorId,
                                          resourceType, resourceId,
                                          metadata, createdAt}))
```

- `scope` is the tenant boundary (the user id; `public` for anonymous share
  views). `seq` is monotonic per scope and starts at 1.
- Canonical JSON sorts object keys, so equal data always hashes equally.
- Appends read the head, build the event and insert it with a unique
  `(scope, seq)` partial index. A concurrent writer that took the position
  gets `E11000` and retries against the new head, so no lock or counter
  document is needed and the chain is serialized across processes.
- Events are append-only: nothing updates or deletes them in application
  code, and entries are never edited in place.

## Verification

```
node --experimental-strip-types scripts/security/verify-audit-chain.mjs [--scope <id>]
```

It exits 1 and names the exact `seq` of the first break: a modified event
(hash mismatch), a deleted one (seq gap) or a reordered pair. The unit and
integration tests pin all three cases.

## Export to WORM storage

```
node --experimental-strip-types scripts/security/export-audit-heads.mjs --out heads.json
```

This writes each scope's head (`seq`, `hash`, timestamp). Uploading that file
to S3 Object Lock in compliance mode, and running it daily, is an ops step:
it needs a bucket with a retention policy and real credentials (HA-011).

## Production database role

The audit collection should be written and read with a role that has only
`insert` and `find` on it (no `update`/`delete`), so an application bug cannot
rewrite history. Creating that role and the WORM bucket in production is a
human action (HA-011); the local and test environment uses the normal user.

## What this does not prove

A hash chain detects tampering by anyone who cannot rewrite the whole chain
from the genesis. It does not prevent an operator with full database access
from replacing every event; WORM-exported heads close that gap by holding an
external reference. Backups follow the same rule: old copies expire with the
backup retention window.
