# MediClarity Lab API Service Level Agreement — DRAFT

> **Status: DRAFT — requires legal review before customer signature (`HA-008` / `HA-021`).**
> Do **not** present this draft as a binding commitment or measured production guarantee. All objectives below are **proposed targets** derived from [`docs/ops/SLO.md`](../ops/SLO.md) (rolling 30-day window, Asia/Kolkata human operations timezone).

## 1. Scope

Applies to paid Lab API (`org.plan = "lab"`) production endpoints:

- `POST /api/v1/structure` (synchronous structuring)
- `POST /api/v1/jobs` and `GET /api/v1/jobs/{id}` (asynchronous structuring)
- Outbound signed webhook delivery (`X-MediClarity-Signature`)

Sandbox traffic, free/beta tiers, scheduled maintenance announced at least 48 hours in advance, and upstream customer outages (invalid `documentUrl`, unreachable webhook target) are excluded.

## 2. Proposed Service Objectives (Targets, Not Measured Production Guarantees)

| Metric                                         | Proposed Target                                                       | Error Budget (30 days)    | Basis                   |
| ---------------------------------------------- | --------------------------------------------------------------------- | ------------------------- | ----------------------- |
| API availability (non-5xx)                     | **99.5%**                                                             | 0.5% (~216 minutes)       | `docs/ops/SLO.md` SLI 3 |
| Lab API `POST /api/v1/structure` p95 latency   | **≤ 5 s** (excludes caller upload & oversized multi-page PDFs)        | 5% of requests may exceed | `docs/ops/SLO.md` SLI 4 |
| Report ingest success rate (2xx / (2xx + 5xx)) | **99.0%**                                                             | 1.0% (~432 minutes)       | `docs/ops/SLO.md` SLI 1 |
| Async job p95 completion                       | **≤ 45 s** (proposed; measured queue metrics land with Valkey/BullMQ) | 5% of jobs may exceed     | `docs/ops/SLO.md` SLI 2 |

> **Capacity caveat:** Current verified load figures in `docs/ops/SLO.md` §7 are localhost single-node measurements. Multi-tenant deployed production uptime and latency remain **unmeasured** until production infrastructure is provisioned and soaked.

## 3. Support & Incident Response (Proposed)

| Severity | Definition                                          | Initial Acknowledgment Target | Update Cadence                   |
| -------- | --------------------------------------------------- | ----------------------------- | -------------------------------- |
| SEV-1    | Complete Lab API outage or suspected PHI exposure   | `[TBD by founder — HA]`       | Every 60 minutes until mitigated |
| SEV-2    | Elevated 5xx rate (>5%) or webhook delivery stalled | `[TBD by founder — HA]`       | Every 4 hours                    |
| SEV-3    | Single-tenant configuration or SDK question         | Next business day (IST)       | Daily until closed               |

## 4. Service Credits

Service credit percentages, caps, and refund procedures are **\[TBD by founder & counsel — HA\]**. No financial remedies are implied by this draft.

## 5. Non-Diagnostic & Data-Handling Boundary

- MediClarity provides **health-information structuring only** — not diagnosis, clinical decision support, prescribing, dosing, or triage.
- Missing reference ranges are returned as not provided / `unknown`; LOINC codes come solely from MediClarity's curated table (unmapped analytes receive local codes with provenance).
- PHI processing adheres to `docs/security/DATA_FLOW_POLICY.md`. Groq is never used for PHI in production.

## 6. Exit, Erasure & Post-Termination

Upon written termination request, API keys are revoked immediately and tenant data deletion follows the DPDP/erasure runbook (`docs/compliance/dpdp/README.md`) subject to legal retention requirements `[TBD by counsel — HA]`.
