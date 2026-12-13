# Service level objectives and alerts (P5 T5.7)

**Status:** proposed. Owner: Vedant Mahajan (solo founder). Reviewed with each release tag.
**Window:** 30 rolling days. **Timezone for humans:** Asia/Kolkata.

These SLOs are **targets**, not measured results. Where a metric does not exist yet,
the document says so instead of assuming a number. Dashboards live in
`deploy/observability/dashboards/`, alert rules in
`deploy/observability/alerts/mediclarity.rules.yml`.

## 1. Services and SLIs

Metric names follow the OTel → Prometheus translation (dots become underscores,
units are appended, counters get `_total`, histograms `_bucket`). The contract:

| Signal                       | Prometheus name                               | Attributes                                                       | Emitted today                           |
| ---------------------------- | --------------------------------------------- | ---------------------------------------------------------------- | --------------------------------------- |
| HTTP server request duration | `http_server_request_duration_seconds_bucket` | `http_route`, `http_response_status_code`, `http_request_method` | yes (T5.3, instrumentation-http)        |
| Pipeline span duration       | `mediclarity_span_duration_bucket`            | `span_name`, `pipeline_step`                                     | yes (T5.3, ingest spans)                |
| Stripe webhook failures      | `mediclarity_webhook_failures_total`          | `pipeline_step`, `error_type`                                    | yes (T5.7 counter in the webhook route) |
| Queue depth / DLQ depth      | `mediclarity_queue_depth`                     | `queue`                                                          | **no** — P9 (Valkey/BullMQ)             |
| Queue wait                   | `mediclarity_queue_wait_seconds_bucket`       | `queue`                                                          | **no** — P9                             |
| GPU utilization              | `mediclarity_gpu_utilization_ratio`           | `device`                                                         | **no** — P3 self-hosted inference       |
| Cost per report              | `mediclarity_cost_per_report_usd`             | `plan`, `modality`                                               | **no** — T5.8                           |

### SLI 1 — Report ingest success rate

Good event: `POST /api/reports/ingest` returns 2xx.
Total: 2xx + 5xx (4xx client errors are excluded: a rejected upload is not an
outage).

```promql
sum(rate(http_server_request_duration_seconds_count{http_route="/api/reports/ingest",http_response_status_code=~"2.."}[5m]))
/
sum(rate(http_server_request_duration_seconds_count{http_route="/api/reports/ingest",http_response_status_code=~"2..|5.."}[5m]))
```

### SLI 2 — p95 time to result

p95 of the end-to-end ingest request duration (the request returns only after the
report and labs are persisted). Modality is not an attribute yet, so one target
covers both today; the per-modality target activates when extraction labels it.

```promql
histogram_quantile(0.95,
  sum by (le) (rate(http_server_request_duration_seconds_bucket{http_route="/api/reports/ingest"}[10m])))
```

### SLI 3 — API availability

Good event: any response that is not 5xx.
Total: every response (4xx counts as available: the server answered).

```promql
1 - (
  sum(rate(http_server_request_duration_seconds_count{http_response_status_code=~"5.."}[5m]))
  /
  sum(rate(http_server_request_duration_seconds_count[5m]))
)
```

### SLI 4 — Lab API p95 latency

```promql
histogram_quantile(0.95,
  sum by (le) (rate(http_server_request_duration_seconds_bucket{http_route="/api/v1/structure"}[10m])))
```

## 2. Objectives and error budgets

| SLO                   | Target     | Error budget (30d)                         | Alert policy           |
| --------------------- | ---------- | ------------------------------------------ | ---------------------- |
| Report ingest success | **99.0%**  | 1.0% of requests (≈ 7.2 h at 100% traffic) | burn-rate              |
| p95 time to result    | **≤ 45 s** | 5% of requests may exceed                  | latency alert          |
| API availability      | **99.5%**  | 0.5% (≈ 3.6 h)                             | multi-window burn-rate |
| Lab API p95 latency   | **≤ 5 s**  | 5% of requests may exceed                  | latency alert          |

Error-budget arithmetic: a 99.5% availability SLO over 30 days allows
`0.005 × 30 × 24 × 60 = 216 minutes` of full outage. The 99.0% ingest SLO allows
432 minutes. The budgets are deliberate: a solo-founder beta should page only
when the error budget is being spent fast, not on a single failed upload.

## 3. Alerting policy

Multi-window, multi-burn-rate (the Google SRE workbook pattern). For the 99.5%
SLO, burn rate = observed error ratio / 0.005:

| Burn rate | Long window | Short window | Meaning                     | Action                |
| --------- | ----------- | ------------ | --------------------------- | --------------------- |
| 14.4×     | 1 h         | 5 m          | 2% of the budget in 1 h     | page now              |
| 6×        | 6 h         | 30 m         | 5% in 6 h                   | ticket / daytime page |
| 1×        | 3 d         | 6 h          | budget will be gone in 30 d | review                |

Routing: Alertmanager sends to `ALERTMANAGER_WEBHOOK_URL` (email/Telegram/Slack
bridge). The destination is a human action (HA) because it needs a real
credential; locally the rules validate without it.

Alerts that are defined but cannot fire yet are marked in the rules file with the
phase that must land first (queue/DLQ → P9, GPU → P3, cost → T5.8). They are kept
so the wiring is reviewed now rather than bolted on during an incident.

## 4. Dashboards

| File                        | Purpose                                                          |
| --------------------------- | ---------------------------------------------------------------- |
| `mediclarity-overview.json` | availability, 5xx ratio, API p95, request rate, webhook failures |
| `mediclarity-ingest.json`   | ingest p95 by pipeline step, span count, slowest step            |

Grafana provisioning mounts `deploy/observability/dashboards/` (see
`deploy/compose/grafana/provisioning/dashboards/dashboards.yml`).

## 5. What is not measured yet (kept explicit)

- Ingest success by modality and time-to-result by modality: the extraction
  stage does not label modality yet.
- Queue depth, DLQ depth, queue latency: no queue exists until P9.
- GPU saturation and cost per report: no self-hosted GPU inference or cost model
  until P3/P9/T5.8.
- Frontend Core Web Vitals: not instrumented; tracked in P12.9.

## 6. Review

- Re-read this file whenever a release tag is cut or an alert fires twice for
  the same reason.
- Tighten a target only with 30 days of data; loosen one only with an ADR.
- The alert rules must keep passing `promtool check rules`.

## 7. Measured evidence (Suite 7, 2026-12-13)

Bench: `tests/benchmarks/benchmark-load.mjs` vs the production server
(localhost, this Windows box; signed-out routes over HTTP, signed-in
handlers in-process via `bench:api`). Raw artifact:
`docs/performance/suite7-load.json`.

HTTP load (120 requests per cell, 0 errors in every cell):

| Route         | c=1 p95 | c=5 p95 | c=20 p95 | c=20 p99 |
| ------------- | ------- | ------- | -------- | -------- |
| `/`           | 15 ms   | 29 ms   | 106 ms   | 107 ms   |
| `/privacy`    | 6 ms    | 21 ms   | 63 ms    | 63 ms    |
| `/terms`      | 6 ms    | 20 ms   | 74 ms    | 74 ms    |
| `/contact`    | 6 ms    | 23 ms   | 73 ms    | 73 ms    |
| `/login`      | 17 ms   | 53 ms   | 161 ms   | 162 ms   |
| `/api/health` | 5 ms    | 23 ms   | 73 ms    | 75 ms    |

In-process handler medians (`bench:api`, in-memory Mongo):
getEntitlements 1.16 ms/op, reminders 1.30, settings 1.06, user-data
2.69, meds 2.27, getReports 1.29, labs (500 rows) 13.8 ms/op,
reminder sweep (200 due) 57.6 ms/op.

Fault injection (all fail loud, bounded, never silent-success):

| Fault                      | Behavior                                   | Bound  |
| -------------------------- | ------------------------------------------ | ------ |
| AI provider unreachable    | health = degraded + `provider_unreachable` | 8 ms   |
| MongoDB connection refused | shipped connectDB throws                   | 30.4 s |
| S3 storage refused         | upload throws ECONNREFUSED                 | 373 ms |

Capacity honesty: localhost numbers exclude network transfer and
shared-tenancy effects; concurrency beyond 20 and signed-in HTTP load
against a deployed instance are **unmeasured**. Shortened soak
(5 min, `/api/health` every ~200 ms): 1,382 requests, **0 errors**,
per-minute p95 stable at 7–9 ms (no drift; tail bucket flushed).
The full 1-hour soak is a manual bench run (`--soak-seconds 3600`). Free-tier production
capacity (hosting/Mongo limits) remains unproven until a deployed
instance exists — these SLOs must not be read as production guarantees.
