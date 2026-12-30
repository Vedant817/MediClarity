# MediClarity operations runbook

Solo-operator procedures (Goal 7/7). Every command here is runnable as
written; anything requiring real credentials is marked **HA** and
tracked in `docs/agent/HUMAN_ACTIONS.md`.

## Deploy

```bash
scripts/ops/deploy.sh            # builds origin/main, records .deploy/last-good.sha
scripts/ops/deploy.sh <git-ref>  # deploy a specific ref/tag
```

The script restarts via pm2 (`mediclarity`) or systemd (`mediclarity`)
when present and exits 2 with manual instructions otherwise — it never
reports success without a restart. Verify after deploy:

```bash
curl -fsS https://<host>/api/health
curl -fsS https://<host>/api/status   # DB/storage/AI-provider component states
```

## Rollback

```bash
scripts/ops/rollback.sh          # back to .deploy/last-good.sha
scripts/ops/rollback.sh <sha>    # or any ref
```

## Backups + restore drill

Daily (cron):

```bash
node --experimental-strip-types scripts/ops/backup.mjs /path/to/backups/$(date +%F)
```

Restore (destructive — clears collections in the dump first):

```bash
node --experimental-strip-types scripts/ops/restore.mjs /path/to/backups/2026-12-13 RESTORE
```

The dump covers MongoDB collections only; object-storage bytes are
restored by the storage provider's own versioning/retention (HA-012).
Drill evidence (automated in `tests/integration/backup-restore.test.mjs`):
backup → wipe → restore round-trips documents, checksum tampering is
refused, and the RESTORE confirmation token is mandatory. Run the drill
against a scratch database after any backup-format change.

## Incident triage

1. **Status first**: `/status` page and `GET /api/status` show database,
   storage provider, AI provider, and operator-disabled AI tasks.
2. **AI provider down / bad outputs**: set `AI_KILL_<TASK>=true`
   (extract, summary, chat, triage, translate, scheduler, visualize,
   enrich, follow-up) and restart — affected routes answer coded 503s
   with human copy; uploads fail cleanly without storing partial
   reports. Unset to re-enable.
3. **Cost runaway**: `AI_MONTHLY_CALL_CAP_PER_USER` (default 500) caps
   per-user provider calls monthly; affected users get coded 429s.
   Raising it requires only an env change + restart.
4. **Abuse bursts**: token buckets guard ingest (20/min/user), export
   (5/min), deletion (3/min), chat/triage (30/min), feedback (10/min).
   Per-instance by design; horizontal scaling needs a shared limiter
   (ADR-0024).
5. **Webhook failures**: `ProcessedWebhookEvent` rows with
   `status:"failed"` are retried by provider redelivery (claim logic
   retries only from failed). Admin console shows the 24h failure count.
6. **Account erasure stuck mid-way**: identity is deleted first, so the
   user cannot re-authenticate — retry with
   `node --experimental-strip-types scripts/account/erase-user.mjs <userId>`
   (idempotent; Clerk 404 is success).

## Admin console

`/dashboard/admin` (allowlist: `ADMIN_USER_IDS` env, comma-separated
Clerk user ids). Shows aggregate counts only (reports, pending upload
sessions, failed webhooks, feedback volume) plus operator-submitted
feedback text. Every view writes an `admin_access` audit event.
No clinical records are exposed there by design.

## Retention + reminder crons

- `POST /api/cron/retention` with `x-retention-secret: $RETENTION_SECRET`
  daily (fail-closed 503 unconfigured — HA-015).
- `POST /api/reminders/sweep` with `x-reminder-secret` daily (existing).

## Observability

- Structured logs via pino (`src/lib/logger.ts`), PHI-scrubbed.
- Traces/metrics: OTel SDK starts only when
  `OTEL_EXPORTER_OTLP_ENDPOINT` is set; self-hosted Langfuse via
  `LANGFUSE_HOST` + `LANGFUSE_PUBLIC_KEY`/`LANGFUSE_SECRET_KEY`
  (OTLP traces at `/api/public/otel/v1/traces`). Every span passes the
  sanitizing exporter (allowlisted attributes, PHI scrubber) before
  leaving the process — there is no unsanitized export path.
- Compose stack for self-hosted observability lives in
  `deploy/compose/` (Grafana/Prometheus/OTel collector).
