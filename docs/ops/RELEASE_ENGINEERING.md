# Release engineering (P9 T9.10)

**Status:** runbook / proposed process. Owner: Vedant Mahajan (solo founder).
Operational commands that exist today are in `docs/ops/RUNBOOK.md`
(`scripts/ops/deploy.sh`, `scripts/ops/rollback.sh`, backup/restore);
this document adds the release discipline around them. A production
deploy that processes real PHI is a human action (HA) — see
`docs/agent/HUMAN_ACTIONS.md`. Nothing here authorises one.

## 1. Deploy shapes: blue/green and rolling

Two supported shapes; pick per environment, never improvise mid-release.

- **Blue/green (preferred for web/API):** build the release image once,
  pin it **by digest**, start it beside the current release (compose:
  second project/blue service; Kubernetes: `deploy/k8s/*` new ReplicaSet),
  gate it on health (§2), then switch routing (reverse proxy / service
  selector) in one step. Keep the previous color running until the soak
  in §5 passes, so rollback is a routing flip, not a rebuild.
- **Rolling (workers first):** deploy workers before web when a release
  expands the schema (§3); replace worker replicas gradually
  (maxSurge/maxUnavailable per `deploy/k8s/worker-deployment.yaml`)
  watching queue depth and DLQ growth. Web follows behind the same
  health gates. Rolling is wrong when old and new code cannot share the
  schema — that is exactly what expand → migrate → contract prevents.

Single-host compose installs that cannot run two colors use rolling +
the existing `scripts/ops/deploy.sh <ref>` path, and accept the brief
restart window. The script records `.deploy/last-good.sha`; it never
reports success without a restart (exit 2 with manual instructions).

## 2. Health-check gating (no exceptions)

A new version receives traffic only after all gates pass, in order:

1. Liveness: the process answers (`/api/health` 200) on the new instance.
2. Readiness: dependencies answer — DB, object storage, queue
   (`GET /api/status` component states; degraded ≠ ready for PHI work).
3. Smoke: signed-out routes + one synthetic ingest through the fixture
   pipeline (§5) succeed on the new instance only.
4. Config: `assertRegionEndpointMatch` cells validate (see
   `src/server/scale/residency.ts`) — a release carrying a cross-region
   PHI endpoint for an org cell fails the gate, by design.

Failed gate = automatic halt. Never "deploy and watch".

## 3. Database migrations: expand → migrate → contract

Migrations are **forward-only**, applied in three separable releases:

1. **Expand:** add new columns/tables/indexes (nullable or defaulted).
   Old and new code both run against this schema. Backfill in §2's
   shadow if the data is large; never backfill inside a deploy window.
2. **Migrate:** ship code that reads/writes both shapes (dual-read,
   write-new), verify counts/values against the old shape on staging,
   then flip reads. Backward-compatible code must survive **one full
   release** in this state so a rollback to the previous build still works.
3. **Contract:** only after the expand+migrate release has soaked (§5),
   drop the old shape in a later release. Contract is its own deploy with
   its own rollback note — after contract, rollback means restore (§6),
   not redeploy.

Rules: no migration renames/drops in the same release that introduces
its replacement; every migration ships with a staging rehearsal result;
irreversible migrations get an ADR (`docs/adr/`) before they run anywhere.

## 4. Feature flags

- Expansion features (playbook P10) and risky paths ship **flag-off by
  default** (`FEATURE_*` keys in `deploy/env/*.env.example`; kill switches
  via `FLAG_KILL_SWITCHES`). The core wedge (upload → explain) is never
  flag-gated.
- Rollout ladder per flag: off → internal/synthetic → one staging cohort
  → percentage or single-org canary → on. Record each step (date, cohort,
  observed queue wait / error rate) in the release entry (§7).
- A flag that has been fully on for one release is removed with its dead
  code path in the next contract step — flags are scaffolding, not config.

## 5. SLO-burn rollback triggers

Rollback is triggered by error-budget burn, not vibes. Budgets and burn
windows are defined in `docs/ops/SLO.md` (proposed targets, 30-day
window); the release-relevant triggers:

| Signal (new version only)                                                | Trigger | Action                                                                               |
| ------------------------------------------------------------------------ | ------- | ------------------------------------------------------------------------------------ |
| API availability burn ≥ 14.4× over 1h (5m short window)                  | page    | immediate rollback (routing flip / `rollback.sh`)                                    |
| Ingest success burn ≥ 6× over 6h                                         | ticket  | rollback unless a named cause is proven unrelated and the burn stops within the hour |
| Queue wait above SLO with sync 503s climbing (`evaluateAdmission` sheds) | —       | shed load first; rollback if the new version's jobs dominate the queue               |
| DLQ depth growing after a worker deploy                                  | —       | halt rolling deploy; roll workers back before web                                    |

Soak before full traffic: the new version takes a rising share
(10% → 50% → 100% on blue/green) with gates §2 re-checked at each step.
After a rollback, the release is **not** re-attempted the same day
without a written cause in the release entry.

## 6. Rollback paths (fastest first)

1. **Routing flip** (blue/green): previous color still warm — seconds.
2. **Previous image by digest** (rolling): redeploy the pinned prior
   digest; schema must still be in expand/migrate state (§3) or this
   path is unsafe.
3. **`scripts/ops/rollback.sh <ref>`** on single-host installs (returns
   to `.deploy/last-good.sha`).
4. **Restore from backup** (post-contract or data corruption): follow
   `docs/ops/DR.md`. This is the only path that loses data since the
   last backup — say so plainly in the incident note.

## 7. Environment parity checklist

Templates: `deploy/env/dev.env.example`, `deploy/env/staging.env.example`,
`deploy/env/prod.env.example`. **Same keys in all three by design; only
values differ.** Before any deploy, work this list against key _names_
(never print secret values):

- [ ] Key sets are identical across the three templates (diff the names;
      a key present in prod but missing in dev fails parity).
- [ ] `MEDICLARITY_IMAGE` is pinned by digest for staging/prod (never a
      floating tag); worker entrypoint matches the build.
- [ ] Residency: every PHI endpoint (S3, DB, inference) sits in its org
      cell's regions per `src/server/scale/residency.ts` (`IN` →
      `ap-south-1`/`ap-south-2`/`asia-south1`/`centralindia`, loopback,
      or internal cluster names only).
- [ ] Secrets live outside the repo (e.g. `/etc/mediclarity/prod.env`,
      mode 0600) and are never reused across environments; empty secret
      must fail fast at startup, not at first request.
- [ ] Feature flags default per §4 in each template (expansion off
      unless deliberately enabled for that environment).
- [ ] Timezone `Asia/Kolkata`, log level, and bind addresses match the
      environment's template; no localhost URLs leak into staging/prod.
- [ ] Observability endpoint set (or explicitly unset) matches the
      template; alerts in `deploy/observability/alerts/` unchanged or
      re-validated with `promtool check rules`.

## 8. Release entry (append per release)

Date · version/tag · image digest · deploy shape · schema step
(expand/migrate/contract/none) · flags changed · gates §2 results ·
soak outcome · rollback used? · follow-ups. Keep entries factual:
unmeasured capacity or SLO claims do not belong here (N9).
