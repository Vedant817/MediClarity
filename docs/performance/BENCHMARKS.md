# Performance benchmarks

_Last updated: 2026-12-31. Harnesses: `scripts/benchmarks/benchmark.mjs` (pure paths),
`tests/benchmarks/api.mjs` (API handlers against in-memory MongoDB). Raw
baseline/final JSON: `docs/performance/benchmark-baseline.json`,
`docs/performance/benchmark-final.json`._

## Method

- Node 24.13.1 on Windows, warmup before every measurement, `us/op =
elapsed / iterations`.
- The machine is noisy: identical runs of unchanged code vary by 2-3x. A
  result is only called an improvement when it is far outside that noise, or
  when an A/B in the same process proves it.
- The headline A/B restores the previous `trend-series.ts` from git and runs
  both implementations in one process, alternating rounds.
- Never claim a multiplier without the command output below.

## Headline: trend series

`buildSeries` over 2,000 lab rows (the trends page and the chronic panel
call it on every render; the API returns up to 500 rows).

| Round (same process, old vs new) | Old      | New    | Speedup    |
| -------------------------------- | -------- | ------ | ---------- |
| 1                                | 725.7 ms | 6.75ms | **107.5x** |
| 2                                | 1176.5ms | 7.30ms | **161.1x** |
| 3                                | 720.5 ms | 4.44ms | **162.4x** |

What changed (all behavior-preserving, pinned by tests):

1. `dayInTimeZone` cached its `Intl.DateTimeFormat` instead of constructing
   one per call (it is called inside sort comparators).
2. The sort decorates each point with its day string once, so comparisons do
   no formatting.
3. For Asia/Kolkata the day is a fixed +05:30 shift (IST has no DST); a test
   checks the shift against `Intl` for 500 instants.
4. ASCII day/id comparisons replaced `localeCompare` inside the sort.

## Pure-path benchmark

Single baseline run vs three final runs (`us/op`, lower is better).

| Path                              | Baseline | Final (range) | Verdict                    |
| --------------------------------- | -------- | ------------- | -------------------------- |
| trends: buildSeries 2000 rows     | 706,540  | 4,072-5,970   | **>100x** (A/B above)      |
| trends: deltaFor (+buildSeries)   | 793,696  | 3,230-5,860   | **>100x** (same cause)     |
| redact: nested log payload        | 156.8    | 85.9-181.7    | within noise (guard added) |
| analyte: findAnalyteByName        | 0.51     | 0.27-0.50     | unchanged                  |
| range: parsePrintedRange          | 7.41     | 4.9-12.3      | unchanged (no code change) |
| audit: canonicalJson + hash       | 135.7    | 11.6-19.7     | unchanged (no code change) |
| audit: canonicalJson nested       | 174.2    | 29.0-52.5     | unchanged (no code change) |
| analytics: validateEvent          | 1.49     | 1.29-2.36     | unchanged                  |
| packet: buildDoctorPacket 60 rows | 3,160    | 2,202-3,885   | unchanged                  |

The audit and packet rows move across runs without any code change, which is
exactly the noise floor; they are reported as unchanged, not as wins. The
redaction fast path (skip the regex scans when text has no digit, `@`, and no
names) is correct but only helps digit-free strings, so its effect here is
inside the noise.

## Memory (same-process A/B, `--expose-gc`)

Heap churn per `buildSeries` call over 2,000 rows, old vs new implementation:

| Round | Old churn | New churn | Old retained | New retained |
| ----- | --------- | --------- | ------------ | ------------ |
| 1     | 404 KB    | 65 KB     | 11 KB        | 3 KB         |
| 2     | 447 KB    | 66 KB     | 10 KB        | 0 KB         |

**6.3-6.8x less allocation** per call. The old code allocated an
`Intl.DateTimeFormat` per comparison; the new code allocates one day string
per point. Not 100x, but measured and repeatable, and it is the reason the CPU
win is possible.

## API level (in-memory MongoDB)

Baseline was one run before batching; final values are the range of three runs.

| Handler                                                                | Baseline | Final                 | Verdict                        |
| ---------------------------------------------------------------------- | -------- | --------------------- | ------------------------------ |
| sweep, 200 reminders all due                                           | 557 ms   | 57-116 ms (median 60) | **~9x** (batched reads/writes) |
| getEntitlements                                                        | 1.49 ms  | 0.81-1.49 ms          | unchanged within noise         |
| GET /api/labs (500 rows)                                               | 21.0 ms  | 13.6-20.1 ms          | unchanged within noise         |
| GET /api/user-data (500 appointments, 200 reports, 100 meds, 300 labs) | 9.18 ms  | 3.54 ms               | **2.6x**, now O(1) in history  |
| GET /api/reminders                                                     | 1.67 ms  | 1.67 ms               | inventory baseline             |
| GET /api/settings                                                      | 1.42 ms  | 1.42 ms               | inventory baseline             |
| GET /api/meds (100 meds)                                               | 4.48 ms  | 4.48 ms               | at its floor (see below)       |
| POST /api/reports/getReports                                           | 1.98 ms  | 1.98 ms               | inventory baseline             |

The sweep now does one aggregate for the newest report per (user, analyte),
one bulk claim, one claim read and one bulk finalize instead of 200 reads and
400 writes. The exactly-once and concurrent-sweep tests still pass: the
per-reminder filter inside the bulk claim is the same lease.

`/api/user-data` used to read the entire appointment history, run it through
`JSON.parse(JSON.stringify(...))` three times and return it (nothing consumed
it). It now returns five upcoming visits and aggregate counts. A regression
test seeds 8 appointments, records the payload size, adds 400 more and asserts
the payload grew by less than 512 bytes while the counters stayed exact.

`/api/meds` is at its floor: `getEntitlements` alone is 1.34 ms of the 4.48 ms,
the rest is two indexed reads and the serialized medication list. No redundant
work was found to remove.

### Reports list path (2026-12-31, F-SU-163)

`POST /api/reports/getReports` used to select the full `summary` of every
report and strip it to a 220-char excerpt per list load, and the reports page
then fetched all of `GET /api/user-data` (nine-query fan-out) just to read
`plan`. Now: `summaryExcerpt` is persisted at write time (ingest + FHIR
import, envelope-encrypted with `summary`), the list projects only the
excerpt, legacy rows derive from a bounded 8K-char prefix and self-heal via
one-time encrypted backfill on read, and `plan` rides the list response from
one `getEntitlements` lookup run in parallel. Harness:
`npm run bench:reports` (200 reports x ~2.8KB summaries, in-memory Mongo,
30 iterations after warmup; machine noise applies - treat <2x as noise).

| Path                                             | Before     | After (3 runs) | Delta              |
| ------------------------------------------------ | ---------- | -------------- | ------------------ |
| getReports, excerpt rows (200)                   | 22.2 ms/op | 9.6-10.8 ms/op | ~2.2x              |
| getReports, legacy rows (200, steady state)      | 17.1 ms/op | 9.0-9.3 ms/op  | ~1.9x              |
| GET /api/user-data (reports page no longer pays) | 5.4 ms/op  | — (removed)    | -1 request, -14 KB |

Wire payload is unchanged (~99 KB for 200 rows: excerpts either way), but
DB-to-server transfer drops from ~560 KB of summaries to ~44 KB of excerpts
per list load, and the reports page loses one HTTP round trip plus the
9-query fan-out. Regression tests: `tests/integration/reports-list-payload
.test.mjs` (persisted excerpt served as-is, `plan` embedded, no full summary
or OCR on the wire). First legacy load before backfill measured 23 ms/op
(fallback query + still-unbackfilled rows) - the backfill is what makes the
legacy path a one-time cost instead of a permanent tax.

### Plan-only user-data fetches removed from meds + settings (2026-12-31, F-SU-164)

The meds page fetched all of `/api/user-data` only for `plan` (free =
downgrade read-only) and the settings page only for `plan` +
`reportQuota`. Both now ride responses those pages already fetch:
`GET /api/meds` embeds the viewer's `plan` (one entitlements lookup in
parallel with the medication list) and `GET /api/settings` embeds
`plan` + `reportQuota` (quota lookup in parallel with preferences).
Measured with `npm run bench:api` (100 iterations for these rows;
single runs, ±noise applies to the small deltas):

| Page data cost (endpoint us/op)      | Before             | After                       |
| ------------------------------------ | ------------------ | --------------------------- |
| Settings page (settings + user-data) | 1158 + 4773 = 5931 | 1686 (settings incl. quota) |
| Meds page (meds + user-data)         | 1711 + 4773 = 6484 | 2005 (meds incl. plan)      |

The endpoint deltas (+528us settings, +294us meds) are the partially
overlapped entitlements/quota lookups; the page-level win is ~3.5x on
these numbers plus one HTTP round trip fewer per page load. In
production the entitlements leg is mostly the 15s cache, so the true
delta is smaller. Profile page still legitimately consumes the full
dashboard payload; mobile Home/Care likewise. Guard:
`tests/integration/plan-embedded-responses.test.mjs`.

### Client bundle: Zod out of /dashboard/tasks (2026-12-31, F-SU-165)

`/dashboard/tasks` First Load was 295 kB against a ~190 kB dashboard
baseline. Bisecting its build-manifest chunks found a 431,933-byte raw
chunk containing all of Zod, pulled in by a three-hop import chain:
tasks page -> `formatDisplayDay` in language-access.ts ->
`normalizeAnalyteName` in analyte-table.ts (the Zod-validated,
JSON-backed curated table module) solely for search synonyms the page
never calls. `normalizeAnalyteName` is a pure string function, so it
moved to dependency-free `src/lib/normalize-analyte-name.ts`
(analyte-table re-exports it; language-access imports the light
module). After: tasks First Load 295 -> 187 kB, route JS 13.5 -> 2.25
kB (production build, `npm run build` route table). Server-side
consumers of the table are unaffected (same module, same behavior;
analyte-table/language-access/labs suites 43/43).

Follow-up chunk audit (same build): scanned the page manifests of
reports (233 kB First Load), appointments (223 kB), reminders, upload,
chat and trends for the Zod signature — zero hits on all of them. Their
extra weight over the ~185 kB baseline is their own route JS (reports
48.5 kB is the large reports page component itself; its biggest unique
chunk is sonner toasts), not a dragged-in validation library, so no
bundle surgery was done there.

### Dashboard recentReports excerpt-first (2026-12-31, F-SU-166)

`getDashboardData` read the full `summary` for the top-5 recentReports
while web dashboard/profile only ever displayed
`toPlainExcerpt(summary)` (line-clamped) and mobile Home already
prefers `summaryExcerpt`. Now the projection is excerpt-first through
`tenantRepos` (so envelope-encrypted excerpts decrypt correctly —
the old direct-model read returned ciphertext for encrypted fields),
legacy rows derive + backfill via the shared helper extracted from
getReports (`src/lib/report-excerpts.ts`), derivation runs in parallel
with the lab-correction aggregate, and the payload carries
`summaryExcerpt` instead of `summary`. Verified consumers: DashboardView,
profile page, mobile Home (excerpt-first fallback chain already).
Matched bench (`npm run bench:reports`, 200 reports x ~2.8KB summaries,
30 iterations): user-data payload 14,035 -> 1,940 bytes (-86%);
wall-clock 6025 -> 5706-5902 us/op (within this machine's noise —
the 10-query fan-out dominates on in-memory Mongo; the structural win
is bytes + client regex CPU + no full summaries crossing).
`npm run bench:api` user-data 5248 -> 4421 us/op (single runs).
Guard: `tests/integration/user-data.test.mjs` (no summary key,
legacy-derived and persisted excerpts).

### Upload pipeline local-stage audit (2026-12-31, F-SU-167)

Ingest stage map (src/app/api/reports/ingest/route.ts): the expensive
legs already overlap — summary LLM promise starts before extraction,
storage PUT starts near the top and is joined after the guard, profile
fetch overlaps, enrichment runs post-response via `after()`. Local CPU
stages measured on this machine (synthetic 57.6K-char report text,
50-1000 iterations): analyte mapper 7.1 us/lookup (`bench:extraction`,
~0.7ms per 100-lab report), summary faithfulness guard ~100
us/summary (`bench:summary`, 0/323 defective accepted), printed-name
scan ~1 us, sensitivity flags ~67 us, modal report date ~4 us/100 labs.
Total local CPU is well under 1% of ingest wall time; the rest is
external OCR/extraction/summary/storage round trips, which need live
credentials to time (UNVERIFIED here — no keys on this box, and a
fixture model would measure the fixture). The one sequential local
addition before the response, possible-duplicate detection (two
indexed reads over <=5 candidate reports), was evaluated for deferral
to `after()`: expected saving is sub-millisecond-to-few-ms against a
user-visible race on the duplicate-review prompt, so it was kept
as-is. Chat/voice context assembly (`patient-context.ts`) is already
bounded and parallel: 8 reports capped at 1800 chars, 100 labs, 50
medications, 20 appointments. Trends series builder (2.09 ms/1000
rows, `bench:trends`), scheduling formatters (cached, `bench:scheduling`
21.5x vs per-call) and the billing event guard (`bench:billing`) were
re-run and remain at their kept designs.

### Large-history percentiles + Slow-4G (2026-12-31, F-SU-181)

`npm run bench:percentiles` (1000 reports / 5000 labs, in-memory
Mongo, real handlers): sequential getReports p50 18-22 ms / p95
25-26 ms, getDashboardData p50 6 ms. At 30-way concurrency
unbounded getReports degrades to p50 309-313 ms / p95 501-503 ms
(single-thread serialization of ~1000-row payloads) and dashboard
to p50 77-111 ms.

**Bounded cursor pagination (F-SU-182).**
`POST /api/reports/getReports?limit=100&cursor=...` now pages by
(createdAt, _id) keyset with `nextCursor`/`hasMore`/`totalCount`
(opt-in; absent limit keeps the legacy unbounded response for
compat). Web reports page loads page 1 + "Load older reports"
(badge/paywall use totalCount), mobile reports FlatList appends
via onEndReached, and trends/visit-prep pickers follow cursors to
completion (bounded 100/page requests, same full lists). Measured
(`bench:percentiles`): paginated sequential p50 9 ms; paginated
30-way concurrent p50 **113 ms** vs 309 ms unbounded (~2.7x under
load, 10x smaller payloads per request). Guard checks limit=50
payload <= 40,000 B plus pagination metadata at 200 reports.
Regression coverage: `reports-list-payload` integration (disjoint
complete pages, totals, INVALID_CURSOR 400) and subject-list
suite (legacy path unchanged).

Slow-4G landing profile added to the harness (1.6 Mbps down /
750 Kbps up / 150 ms RTT + 4x CPU): LCP **3700 ms** (434 KB JS is
transfer-dominated; exceeds the 2500 ms budget — guard treats
Slow-4G LCP as warn >2500, fail >4500 regression ceiling), CLS
0.002, INP 368 ms, TBT 343 ms. Record regenerated on the kept
variable-font build: desktop INP 56 ms, low-end 424 ms.

Static-weights Devanagari variant A/B: fonttools-instanced static
400/500/600/700 subsets (49-53 KB each) measured en->hi 416 ms —
inside the variable-font band (376-512 ms), no improvement, so the
statics were reverted; shaping/layout cost is inherent to the
first complex-script render at display size in this lab. The
variable subset (F-SU-177) remains.

**Slow-4G gzip correction (F-SU-184).** The harness static server
sent uncompressed assets, overstating Slow-4G transfer costs vs
production (Next serves gzip). With gzip enabled in the harness:
Slow-4G LCP **1460 ms** (inside the 2500 ms budget), FCP 1400 ms,
CLS 0, INP 408 ms (warn), JS wire 132 KB; low-end LCP 992 ms /
INP 352 ms; desktop LCP 180 ms / INP 48 ms. The earlier
3700 ms figure is retained in history as the uncompressed-static
artifact, superseded by these production-representative numbers.
Guard: Slow-4G LCP now passes outright; warnings remain only for
low-end/slow4g INP (known exceedance ceilings).

### Landing JS composition audit (2026-12-31, F-SU-183)

Chunk inventory of the landing route (`/page` manifest): 449,489 B
raw JS / 134,804 B gzip across 13 files. The largest chunk
(187,588 B) is ReactDOM + Next runtime; the next are shared
framework/app chunks. Marker scans found **no** heavy libraries on
landing (no zod/clerk/sonner/framer/date-fns). Client islands are
small (LanguageToggle, HeroCopy, HeroDisclaimer, one BillingButton
in pricing); deferring the single below-fold BillingButton would
save only a few KB — under Slow-4G transfer noise, so no code-split
was taken. The 97.3 KB middleware bundle is Clerk's (51-line
middleware; matcher already excludes static assets). Slow-4G LCP
(~3.7 s) is therefore framework-transfer + throttled-parse bound;
the remaining lever is structural (less framework JS), not island
deferral. Record stands: Slow-4G LCP 3700 ms / CLS 0.002 /
INP 368 ms in `landing-render.json`.

### CI performance guard (2026-12-31, F-SU-179)

`npm run bench:guard` (`tests/benchmarks/perf-guard.mjs`) is wired
into the `web-perf` CI job after the Lighthouse ratchet, plus a
fresh landing measurement (`--static`) checked by
`bench:guard -- --landing-only`. Thresholds are regression ceilings
with ~3-4x headroom over local baselines (CI runners are slower and
noisier; op counts and payload shapes are exact):

| Check                       | Local baseline            | CI ceiling                      |
| --------------------------- | ------------------------- | ------------------------------- |
| getReports (200 reports)    | ~7-10 ms/op, 103,516 B    | 30,000 us/op, 130,000 B         |
| getDashboardData            | 10 mongo ops              | <= 12 ops                       |
| Reminders GET               | 2 mongo ops               | <= 3 ops                        |
| Landing desktop LCP/CLS/INP | 176 ms / 0.001 / 56 ms    | <= 2500 ms / <= 0.1 / <= 200 ms |
| Landing low-end LCP/CLS     | 1284 ms / 0.002           | <= 2500 ms / <= 0.1             |
| Landing low-end INP         | 432 ms (known exceedance) | warn > 200 ms, fail > 700 ms    |

Verified locally: guard exits 0 (12 PASS, 1 WARN for the known
low-end INP exceedance); forced breach
(`PERF_GUARD_REPORTS_MAX_US=1`) exits 1. **Verified in CI**
(run 53162423797, workflow_dispatch on feat/reliability-plan):
`web perf` job success with both guard steps green — getReports
6248 us/op on the runner, payload 103516 B, ops 10/2; fresh landing
measurement in CI: desktop LCP 108 ms / CLS 0.007 / INP 96 ms,
low-end LCP 368 ms / CLS 0.001 / INP 208 ms (WARN, above the 200 ms
budget by 8 ms on that runner — the warn-not-fail design exercised
as intended). Note the CI runner's throttled low-end INP (208 ms)
vs this dev box (408-512 ms) — lab INP is host-sensitive; neither
is field data.

### Flow audit status (2026-12-31)

Audited with local evidence this program: reports list, dashboard/
profile payload, meds + settings plan embedding, tasks/reports/
appointments/reminders/upload/chat/trends bundles, ingest local
stages, chat/voice context bounds, trends/scheduling/billing pure
benches. Android startup/scrolling/camera/focus were subsequently
measured on the emulator + release build (F-SU-171/175/176/177).
Final UNVERIFIED list with owners (2026-12-31, F-SU-180):

- Field p75 CWV (LCP/INP/CLS budgets <=2.5s/<=200ms/<=0.1): needs a
  production deploy + RUM/CrUX collection. Owner: prod deploy
  decision (HA-gated). Lab proxies measured; no budget claimed met.
- Signed-in web interaction timing: needs HA-006 Clerk credentials
  in a browser session. Owner: user-provided test credentials.
- Production p50/p95/p99, pool pressure, live egress: needs prod
  access. Owner: prod deploy decision (HA-gated).
- External OCR/LLM leg latency: needs provider keys. Owner:
  real-money credential decision.
- Physical-device camera/battery: emulator evidence only (virtual
  camera scene, AC-powered virtual battery). Owner: physical
  device availability.
- Low-end lab INP 408-512 ms (local) / 208 ms (CI runner) vs 200 ms
  budget: open finding, superseded only by field data. Owner:
  future field INP; CI regression ceiling (700 ms) active now.

### Query-count + explain-plan profile (2026-12-31, F-SU-168)

New harness `npm run bench:profile` (seeded in-memory Mongo: 500
reports, 3000 labs, 400 appointments, 100 meds; mongoose-debug op
counts + executionStats). Findings:

- `getDashboardData`: 10 ops/call, ~6.5-7.2 ms/op. Every shape is
  IXSCAN with docsExamined == nReturned (recent5: 5/5, month count:
  31/31, abnormal latest-3: 3/3, corrections aggregate: 3/3). The
  appointments-by-status aggregate scans all of the user's
  appointments (400/400 at seed scale) — a covered
  `{patientId:1,status:1}` index would zero the FETCH, but at
  realistic appointment counts the saving is sub-noise against a
  permanent write/storage tax, so it was evaluated and NOT added.
- Reminders GET had an N+1: one `labresults.findOne` per analyte per
  reminder (parallel, but up to ~25 round trips). Batched into a
  single `$group $max(date)` aggregate shared with bundle previews:
  ops/call 6 -> 2 (find + aggregate). Wall-clock in-memory within
  noise (4106 -> 5030 us/op single runs); the win is round trips and
  connection pressure on real Mongo. Guard: reminders integration
  suite 10/10.
- Trends labs GET: 3 ops, IXSCAN, but 22.5-29.9 ms/op consuming the
  body — it is payload-bound (414,826 bytes / 500 rows ≈ 829B/row;
  both web trends and mobile Care consume most projected fields via
  `original`/`normalization`, so no field trim was taken).
- Voice context: 13 ops/call; the apparent duplicate meds/appointment
  finds are deliberate cap-overflow queries (fire only when counts
  exceed the 50/20 caps), and the 4 countDocuments feed context facts
  and those decisions. No change.

### Remaining-flows static audit (2026-12-31, F-SU-169)

Code-level audit of the flows not covered by the benches above
(no device/browser run this slice — see UNVERIFIED above):

- **Expo refetch**: `mobile/src/api.ts` has an auth-token cache but no
  data cache. Home and the mobile reports list `load()` on mount AND
  on every `useFocusEffect` (tab switch back = full
  `/api/user-data` or reports refetch); other Care screens load on
  mount/actions. A staleness-window focus cache is the obvious next
  mobile slice, but it needs device verification plus invalidation
  proof on upload/edit/logout/profile-switch (the existing
  `consumeDashboardStale` flag covers upload only) — recorded, not
  shipped blind.
- **Exports**: `collectUserExport` is hard-capped per collection
  (1000 reports, per-kind caps for labs/corrections/meds/etc. with
  `limit(cap+1)` truncation flags) — bounded, no change.
- **Family switching (web)**: `SubjectSwitcher.switchTo` clears
  sessionStorage and does a full `window.location.reload()` — the
  safe invalidation choice (no cross-profile stale cache possible),
  at full-reload cost. Soft-refetch would require subject-keyed fetch
  deps on every page; larger refactor, needs browser verification.
- **PDF/3D lazy loading**: jsPDF + doctor-packet are dynamic-imported
  on demand in the reports page; `ReportVisualize` and `OrganCompare`
  are `next/dynamic` `ssr:false`. Verified against the build
  manifest: zero Three.js/GLTFLoader bytes in the reports page
  initial chunks.
- **Corrections**: read-side correction-count aggregates are IXSCAN
  (see F-SU-168); write path is one aggregate-free update + version
  bump. No change.

## Redaction floor

Profile of a 95-leaf, 1.3 KB telemetry payload: `redact` 92-124 us, of which
scrubbing every leaf string is 42-50 us and the walk itself 0.2 us; the rest is
key scrubbing and classification.

Two candidate optimizations were measured and rejected:

- **One combined PII regex instead of seven sequential replaces**: 404 us vs
  291 us on a 400-string corpus (slower), and it disagreed with the sequential
  result on 1,001 of 20,000 adversarial strings. The sequential scrubber is
  both faster and the only equivalent one.
- **Memoized key classification**: same-process A/B 1.32x, 1.21x, 0.98x -
  inside this machine's noise. Reverted rather than keeping an unproven cache.

The floor is the seven regex scans over the actual text; the current
implementation is at it.

Other measured improvements:

- `LabResult` gained a `{ userId: 1, date: -1 }` index. At 20,000 rows on
  in-memory Mongo the sorted 500-row read went from 12.5 ms to 9.3 ms (1.3x);
  a disk-backed collection at production scale benefits far more because the
  sort is no longer computed in memory.
- The trends page stopped requesting `?groupBy=test`. The route's `grouped`
  half duplicates the whole labs array and had no consumer (verified by
  grep), so the page's payload and serialization are roughly halved.

## Client render

Interaction timing (hydration, input latency) on the signed-in dashboard needs
Clerk credentials (HA-006). The public landing page needs none, so it was
measured in headless Chromium with `scripts/dev/measure-landing-render.mjs`
(production build, three runs, median; the low-end profile is 4x CPU
throttled, the convention Lighthouse mobile uses). Raw evidence:
`docs/performance/landing-render.json`.

**Landing page render** (the built HTML and JS served statically, so the
measurement is the client work and not middleware):

| Metric (median)              | Desktop    | Low-end (4x CPU) |
| ---------------------------- | ---------- | ---------------- |
| LCP                          | 228 ms     | 1,192 ms         |
| TBT                          | 0 ms       | 1,811 ms         |
| Longest task                 | 178 ms     | 966 ms           |
| Long tasks                   | 2          | 10               |
| Hydration-ready (idle proxy) | 1,424 ms   | 4,496 ms         |
| JS payload                   | 596 kB raw | 553 kB raw       |

Caveats, measured not guessed:

- The static server sends no compression, so the JS column is raw bytes; the
  Next server delivered the same bundle as **102 kB over the wire** (gzip).
- Run-to-run spread is real: LCP was 184 ms / 228 ms on desktop and 600 ms /
  1,192 ms on the throttled profile across two full runs. Only the order of
  magnitude is a claim.
- Against the production Next server (not static), LCP was ~5.2 s because
  TTFB was ~5.1 s: the placeholder Clerk key makes middleware wait on a fake
  handshake. That is an artifact of missing credentials, not app work; it is
  why the static run is the client-render measurement and the server run is
  kept only as a TTFB note.

**2026-12-31 re-run (F-SU-170).** Same harness, production build from the
current tree, system Chrome via the new `--chrome` channel flag
(Playwright-managed Chromium was not installed on this box; the earlier
`npx playwright install chromium` attempt died with its shell). Two
full runs (median of 3 each): desktop LCP 168-180 ms, TBT 0 ms, longest
task 0-58 ms; low-end (390px, 4x CPU) LCP 1,208-1,428 ms, FCP 404-488 ms,
TBT 387-403 ms, longest task 437-510 ms, hydration-ready ~3.1-3.2 s.
JS payload 434 kB raw across 13 files (largest chunk 183 kB shared
framework). Against the 2026-12-10 recorded run: low-end TBT improved
1,436 -> ~400 ms and FCP 768 -> ~450 ms, while low-end LCP nominally
regressed 768 -> ~1,300 ms (browser/chunking changed since; treat the
cross-run LCP delta as inconclusive, the TBT/FCP deltas as directional
only). Budget read: low-end lab LCP ~1.2-1.4 s is inside the 2.5 s
target; TTFB 3 ms is the local static server, not production. Raw
evidence refreshed in `docs/performance/landing-render.json`.

**CLS follow-up (same day, F-SU-171).** The harness now accumulates
layout-shift via PerformanceObserver (web-vitals definition:
`hadRecentInput` excluded). Two further full runs: CLS desktop 0.001,
low-end 0.002 in both — two orders of magnitude inside the 0.1 budget
on the landing page (lab, static-served).

**INP follow-up (F-SU-172, isolated in F-SU-173).** The harness now
also records Event Timing entries and drives scripted clicks after
an idle wait (hydration-ready, so clicks measure steady-state
responsiveness): mobile-menu summary toggle, in-page anchors, header
button. Lab INP proxy = worst interaction duration per run, median
of 3 runs: desktop **56-64 ms** (4 click samples/run) — inside the
200 ms budget; low-end (4x CPU) **464-480 ms** — **exceeds** the
200 ms budget in this lab profile. Per-attempt isolation (F-SU-173)
corrected the initial attribution: the first low-end runs never
actually clicked the anchors (Playwright `first()` matched the
hidden desktop-nav copies and timed out; the menu toggle is a
`<summary>`, not a `<button>`). With `:visible` selectors all five
interactions fire on low-end: anchors **40-72 ms**, menu toggle
**184-216 ms**, and the header language toggle **~480-512 ms** in
every run — the outlier. The toggle's own work is trivial
(localStorage write + event dispatch; HeroCopy re-render), so the
~500 ms most likely reflects main-thread backlog under throttling at
click time (same runs: TBT 868-888 ms), not toggle cost. No page fix
is justified from this lab proxy alone; it stays an open finding.
This is a scripted-click lab proxy on a fast host with CDP
throttling, not field INP (p75 of real interactions). Record run:
LCP 244/1184 ms, CLS 0.001/0.002, INP 56/480 ms, TBT 0/888 ms
(desktop/low-end), `docs/performance/landing-render.json`.

**Isolation + font fix (F-SU-177).** Bidirectional toggle clicks
separated the cause: en->hi 464-512 ms vs hi->en **40 ms** on
low-end — first Devanagari render via OS fallback fonts is the cost
(long task starts ~11-31 ms after the click), not backlog. Added a
self-hosted Noto Sans Devanagari subset (120 KB variable woff2,
unicode-range gated so it downloads only for Hindi renders; OFL in
public/fonts) to the Geist stack. Re-measured: en->hi long task
335 ms / duration 376 ms single-run; 3-run record INP desktop
56 ms / low-end **408 ms** (was 480-512), LCP 188/1240 ms,
CLS 0.001/0.000. Improved ~15-20% plus consistent Hindi typography,
but still above the 200 ms lab budget for this one interaction
under 4x throttling — heading shaping/layout itself dominates.
Kept, recorded open.

**Preload A/B (F-SU-178, reverted).** Preloading the Devanagari
subset on landing (`<link rel=preload as=font>`) was tested and did
not help: en->hi 472 ms (long task 443 ms at click start), inside
the pre-existing 408-512 ms band — the font download/decode was
never the bottleneck; shaping + layout/paint of the display-size
Devanagari heading is. Preload reverted (it taxed every landing
load with 120 KB for zero measured gain). Re-record on reverted
build: INP desktop 56 ms / low-end 432 ms, LCP 176/1284 ms,
CLS 0.001/0.002. Verdict: the remaining excess is inherent to a
first complex-script render at display size under 4x throttling in
this lab; field INP p75 impact is limited to the rare
language-toggle interaction (all other scripted interactions
40-216 ms low-end).

**Release camera (F-SU-177).** On `aureka_pixel` with the release
build: Upload -> "Photograph the report" opens the camera
(indicator lit, virtual-scene preview rendering with capture
control) within ~3 s of tap. Idle battery drain is not measurable
on the emulator (virtual battery on AC per `dumpsys battery`);
physical-device camera/battery evidence remains UNVERIFIED.

**Release Android build: BLOCKED on this host (F-SU-174).** Attempted a
local release APK (`gradlew assembleRelease`, debug-signed per template)
to measure release startup/scrolling/focus on the emulator. The build
gets through dependency download and native worklets compilation but
fails in `:app:buildCMakeRelWithDebInfo` for react-native-gesture-handler
codegen: `ninja: error: mkdir(...rngesturehandler_codegen_autolinked_build/
CMakeFiles/.../C_/mcmobile/node_modules/react-native-gesture-handler/
shared/shadowNodes/react/renderer/components/rngesturehandler_codegen):
No such file or directory` — the duplicated absolute source path under
the build dir exceeds Windows MAX_PATH (~282 chars) even from a short
`C:\mcmobile` copy of the project (a junction does not help: Gradle
canonicalizes it back). Secondary friction: Java HTTPS to
services.gradle.org timed out (curl worked; wrapper dist placed
manually). EAS cloud builds would avoid this but need an Expo account
login; WSL2 Ubuntu exists on this host but has no JDK/Android SDK
installed (multi-GB setup, not attempted). Release-build startup,
scrolling, camera and battery therefore remain UNVERIFIED; the dev-build
emulator evidence in F-SU-171 stands as-is.

**Release build measured on emulator (F-SU-175).** The MAX_PATH blocker
above was worked around by building inside WSL2 Ubuntu (user-space
Temurin JDK 17 + Node 22 + Android SDK 36/NDK 27 in `$HOME`; mobile
source copied to `~/mcmobile`, `npm ci` there, `./gradlew
assembleRelease` — BUILD SUCCESSFUL in 22m44s; debug-signed release APK
41.9 MB x86_64). On `aureka_pixel`: install retained the signed-in
session; cold startup `am start -W` TotalTime 3785 ms (first launch
after install) then 958/978 ms on forced-stop relaunches; Home and
Reports render signed-in data and scroll flings work (screenshots).
Focus-refetch counts were then measured on a **measurement-only
release variant** (F-SU-176): the stock bundle calls the production
API because release builds refuse cleartext env URLs by design
(`api.ts` guard) and Android blocks cleartext at OS level. In the
disposable WSL copy only (repo source untouched), the guard was
disabled, `usesCleartextTraffic` enabled, and
`EXPO_PUBLIC_API_URL=http://10.0.2.2:3101` forced into the Gradle
bundle env. Result matches dev-build behavior: launch = 1x
`/api/user-data`, first Reports focus = 1x `getReports`, rapid
switches inside 30s = 0 requests, first switch after expiry = 1
refetch (90 ms). Scroll frame stats (`dumpsys gfxinfo framestats`,
5 flings, 174 frames): p50 17 ms, p90 38 ms, p95 44 ms, p99 48 ms;
janky (modern def) 14 frames (8.05%).

**Mobile focus-refetch A/B (emulator, F-SU-171).** Expo Home and the
mobile reports list refetched on every focus. Measured on the
`aureka_pixel` emulator (signed-in dev build, Metro JS, local prod API
behind a logging proxy on :3101): before the change, every Home<->Reports
switch issued exactly 1 API request (4 switches, 4 requests). After a
30s freshness window (`mobile/src/dashboard-cache.ts`, per-resource
timestamps; upload/correction `markDashboardStale` and sign-out reset
authoritative): rapid switches within the window issued 0 requests,
the first switch after 30s expiry refetched, and pull-to-refresh
refetched immediately inside the window. No mobile subject-switch,
med-mutation, or report-delete paths exist to invalidate (verified by
grep: meds screen is read-only, no delete handler). Metro dev bundle
(4390 modules, 15.8s) is not release-build evidence.

**After scoping Clerk to the authenticated groups.** `ClerkProvider` moved
from the root layout into `(app)/layout.tsx` and a new `(auth)/layout.tsx`;
the marketing, pricing and share pages no longer ship Clerk at all (verified
at runtime: the landing HTML contains zero Clerk references, the login page
still contains Clerk's script and UI).

| Metric (median)         | Before      | After  | Change       |
| ----------------------- | ----------- | ------ | ------------ |
| JS payload (raw)        | 553-596 kB  | 424 kB | -23% to -29% |
| JS files                | 12-13       | 9      |              |
| Low-end TBT             | 1.59-1.81 s | 1.44 s | ~1.1-1.26x   |
| Low-end longest task    | 966-1096 ms | 668 ms | 1.45-1.64x   |
| Low-end hydration-ready | 4.04-4.50 s | 3.16 s | 1.28-1.42x   |
| Desktop hydration-ready | 1.42 s      | 1.25 s | 1.14x        |
| Desktop LCP             | 184-228 ms  | 200 ms | unchanged    |

The measured JS reduction (129-172 kB) is smaller than the earlier 209 kB
attribution estimate because Clerk's chunks load lazily; the delta is the
number to trust.

**Attribution and floor.** The two framework chunks are 340 kB raw (React +
Next runtime) and must execute before anything hydrates, so a 100x cut is
impossible. With Clerk gone from public pages, what remains is the framework
floor. Dashboard interaction measured signed-in 2026-12-11 (dev server): LCP 3.4-13.3 s across runs (dev-compile + Clerk handshake dominated), CLS 0.17 stable, INP unavailable headless - production-build re-measure now done - see signed-in Lighthouse row below (2026-12-13).

## Route bundles

| Route                   | Before | After  | Change         |
| ----------------------- | ------ | ------ | -------------- |
| /dashboard/appointments | 293 kB | 235 kB | -58 kB (1.25x) |
| /dashboard/reports      | 284 kB | 262 kB | -22 kB (1.08x) |
| Shared First Load JS    | 103 kB | 103 kB | unchanged      |

The two cuts move components that only render inside inactive tabs (the
three.js visualizer, the two schedulers) behind `next/dynamic`, so they load on
demand.

**Hard floor (from the build itself).** `/_not-found` is a 1 kB page with a
104 kB First Load JS: every route pays ~103 kB of shared React/Next runtime
before any product code runs. A 100x cut (to ~1 kB) cannot contain a React
runtime, so it is impossible by construction, not just unlikely. The only
reducible part is route-specific code; the heaviest route carried 190 kB of it
above the floor, so the maximum possible route reduction is ~2.8x. The
remaining idea, virtualizing the 500-row trends table, needs browser timing
(HA-006) before it can be claimed as a win rather than a guess.

## API floor: /api/labs at 500 rows

Component profile on in-memory MongoDB (single run, 30 iterations):

| Component                           | Time     |
| ----------------------------------- | -------- |
| Mongoose lean read, 500 rows        | 7.37 ms  |
| Same read with a projection         | 7.09 ms  |
| JSON.stringify the payload (288 KB) | 4.51 ms  |
| Full route                          | 13.79 ms |

The route sits ~2 ms above the sum of its irreducible parts (read + serialize
= 11.9 ms). Serializing 288 KB alone costs 4.5 ms, so a 100x target (0.14 ms)
is below the serialization floor: it is impossible without returning about
100x less data. A projection saves 0.3 ms and was not taken; pagination, not
optimization, is the only lever left, and the API already caps the page.

## Inventory: what has been measured

| Dimension                 | Measured       | Result                                      |
| ------------------------- | -------------- | ------------------------------------------- |
| Pure CPU hot paths        | yes            | 1 path >100x, others unchanged              |
| Memory / allocation       | yes            | 6.3-6.8x on the trends path                 |
| API handler latency       | yes            | 8 handlers; sweep ~9x, rest recorded        |
| API per-handler floor     | yes            | /api/labs within ~2 ms of read + serialize  |
| Database index plan       | yes            | 1.3x at 20k in-memory rows                  |
| Network payload           | yes            | trends response roughly halved              |
| Route bundles             | yes            | 1.08-1.25x cuts; 103 kB shared floor proven |
| Tooling timings           | yes            | lint ~2x, test 2.1x; typecheck at floor     |
| Client render/interaction | measured (dev) | CLS 0.17; LCP/INP caveats below             |

## Tooling timings

| Gate      | Baseline  | Final     | Change | Floor / why                                       |
| --------- | --------- | --------- | ------ | ------------------------------------------------- |
| lint      | 8.0 s     | 3.4-4.2 s | ~2x    | ESLint + typescript-eslint startup (~3 s) remains |
| typecheck | 6.2 s     | 6.2 s     | none   | incremental already on; 3,773 files parsed        |
| test      | 20.1 s    | 9.4 s     | 2.1x   | slowest test file is now 5.9 s                    |
| build     | 73 s cold | 73 s cold | none   | not profiled further                              |

How they were profiled and reduced:

- **test**: per-file timing showed one file, `git-hooks.test.mjs`, took
  20.4 s by itself - the whole gate's critical path (the next slowest file was
  3.1 s). Its real-Git commit-msg test also ran the pre-commit hook, which has
  its own actual-Git test, so it paid for gitleaks + lint-staged + npm startup
  twice per commit. Isolating it to the hook under test: 20.4 s -> 5.9 s, and
  the full gate 20.1 s -> 9.4 s. The pre-commit wiring is still covered by its
  dedicated test.
- **lint**: ESLint re-checks every file on every run. `--cache` makes the
  second and later runs reuse unchanged files: 7.6 s -> 4.2 s warm (3.4 s with
  one file changed). The remaining ~3 s is ESLint plus the TypeScript plugin
  starting up, which a cache cannot remove.
- **typecheck**: `tsc --diagnostics` reports 3,773 files / 643,447 lines,
  parse 3.76 s + bind 0.67 s. `incremental` is already enabled in tsconfig
  (with a gitignored `tsconfig.tsbuildinfo`), `skipLibCheck` is already on,
  and tsc is single-threaded, so there is no safe reduction left; a 100x
  (62 ms) is far below process startup alone.

These dimensions have documented floors rather than 100x results, and every
change above was re-run against the full suite (green).

## Reproduce

```bash
npm run bench                      # pure paths, prints a table
npm run bench -- --out out.json     # also writes raw numbers
npm run bench:api                  # API handlers against in-memory MongoDB
```

## Self-hosted LLM extraction (2026-12-11, gap B)

`npm run bench:ollama` - real extraction path, frozen dev golden set, scored
identically to `bench:models`. Machine: this Windows box (24 threads, CPU).

| Model                                               | Pinned names | Exact-count files | Rows  | Steady ms/report              | Failures |
| --------------------------------------------------- | ------------ | ----------------- | ----- | ----------------------------- | -------- |
| ollama/qwen2.5:7b (local CPU)                       | 22/23        | 5/7               | 53/55 | 29,043                        | 0        |
| ollama/qwen2.5:14b (local CPU, 1 report)            | 1/1          | 1/1               | 4/4   | 454,163 (single small report) | 0        |
| hosted openai/gpt-oss-120b (recorded, bench:models) | 23/23        | 7/7               | 55/55 | 9,100                         | 0        |

Ingest starts the summary round-trip before extraction and settles it against normalized labs afterwards (template fallback needs the rows), so on the CPU-Ollama default the two LLM calls overlap rather than serialize; extraction still dominates wall time. Single-run values; LLM extraction is nondeterministic - an independent re-run measured 23/23 pinned, 6/7 exact-count, 54/55 rows at 27.7 s/report (±1 row / ±10% latency between runs). Local inference is the PHI default despite CPU latency; the hosted path is
opt-in for non-PHI/staging/synthetic runs only (gap B gate in getLLM/boot).

## Suite 4 - Voice WER via hosted STT (2026-12-13, Goal 4/7)

Hosted Groq Whisper (`whisper-large-v3-turbo`) only - no local models
(ADR-0021/0022). FLEURS test clips, first 15 per language (en_us
stand-in: en_in is absent from the current `google/fleurs` parquet
conversion; Svarah is HF-gated, HA-014). Bench:
`tests/benchmarks/benchmark-voice-wer.mjs`, artifact
`docs/performance/suite4-voice-wer.json`. Free-tier 429s retried with
backoff (all 30 clips eventually transcribed); latencies are
successful-attempt medians.

| Language | Clips | mean WER | mean CER | median latency | Medical terms  |
| -------- | ----- | -------- | -------- | -------------- | -------------- |
| en_us    | 15    | 0.0512   | 0.0283   | 288 ms         | 3/3 recognized |
| hi_in    | 15    | 0.3048   | 0.1197   | 408 ms         | 1/1 recognized |

Hindi read-speech WER is materially worse than English (0.30 vs 0.05;
two hosted runs: 0.343 pre-normalization-fix and 0.3048 after - the
delta confounds the danda fix with ordinary run variance, single-run
aggregates only, no per-clip hypotheses stored)
while CER stays low (0.12) - word-boundary/tokenization errors dominate;
Hindi voice UX needs correction loops. Medical vocabulary in FLEURS
transcripts is sparse (4 term occurrences total), so the medical-term
claim is thin by construction. Deferred (ADR-0022): Svarah, en_in,
Common Voice Hindi, TTS intelligibility (no TTS credential), custom
synthetic medical-term speech (needs hosted TTS), any local-voice
comparison (off-PC per ADR-0021).

## Suite 10 - Funnel instrumentation audit (2026-12-13, Goal 4/7)

`tests/benchmarks/benchmark-funnel.mjs` (artifact
`docs/performance/suite10-funnel.json`): all 8 funnel-critical events
exist in the analytics allowlist (signup_completed,
report_upload_started/processed/failed, results_viewed, paywall_shown,
checkout_started, subscription_started); 0 non-allowlisted literal
call sites; 0 PHI-shaped properties at call sites or in
`report_processed` spec. Four allowlisted events have no emission call site yet (`signup_completed`,
`report_upload_started`, `results_viewed`, `subscription_started` -
allowlisted is not emitted). Gaps (recorded, not hidden): no
user-correction event exists (correction rate uninstrumented);
time-to-first-value and upload success _rates_ need live transport
timestamps (PostHog configured transport + production traffic) —
synthetic timing deferred to a signed-in upload e2e. Upload success
rate is partially observable today via report_failed error classes.

## Suite 8 - Security: malicious files, IDOR matrix, ASVS (2026-12-13, Goal 4/7)

Malicious-file bench (`tests/benchmarks/benchmark-malicious.mjs`,
artifact `docs/performance/suite8-malicious.json`) - all PASS:
zip rejected (type + magic spoof), 15 MB+1 rejected, MIME spoof
rejected, PDF/HTML polyglot inert in the text-layer parser,
JS-bearing PDF inert, **EXIF/GPS stripped before storage** (sharp
re-encode in ingest `uploadReport`; marker absent after strip,
dimensions preserved; fails closed on decode error).

Tenant isolation (`tests/integration/tenant-isolation.test.mjs`, in
CI integration job): cross-user report/FHIR/reminder-by-id all 404
with no data leak and no mutation; list routes scoped per user;
unauthenticated sweep over all 49 route files (48 matrix entries +
health; 45 executed dynamically, 4 harness-import skips documented,
static identity-safety test covers the rest) - none returns 200. Integration suite: 124 pass / 4 skipped of 128 (measured locally + CI; F-SU-12 fixed 2026-12-13).

`docs/security/ASVS.md` carries the chapter checklist with
evidence and owned gaps (PHI encryption at rest until HA-012,
Semgrep CI adoption, ZAP vs staging). Scanners: gitleaks (CI +
pre-commit), `npm audit` prod gate (0 findings), Semgrep first run
2026-12-13: 3 informational dynamic-regex findings, triaged.

## Suite 7 - Load, soak & fault injection (2026-12-13, Goal 4/7)

Bench: `tests/benchmarks/benchmark-load.mjs` (artifact
`docs/performance/suite7-load.json`). HTTP load vs the production
server (localhost): 6 signed-out routes x concurrency 1/5/20 x 120
requests - **0 errors in all 2160 requests**; worst p95 = `/login`
161 ms at c=20, landing p95 106 ms at c=20, health p95 73 ms at c=20 (tables generated from the artifact).
In-process signed-in handler medians (`bench:api`): 1.06-2.69 ms/op
for settings/reminders/user-data/meds/getReports/entitlements,
13.8 ms/op for labs at 500 rows, 57.6 ms/op reminder sweep (200 due).

Fault injection (deterministic, all fail loud within bound):
AI provider unreachable -> health degraded + `provider_unreachable`
in 8 ms; MongoDB refused -> shipped connectDB throws in 30.4 s; S3 storage
refused -> upload throws in 373 ms. No silent success paths.

SLOs: `docs/ops/SLO.md` section 7 now carries this measured evidence
alongside the pre-existing targets. Capacity honesty: localhost
numbers exclude network/shared-tenancy; concurrency >20 and signed-in
HTTP load on a deployed instance are unmeasured; free-tier production
capacity remains unproven until deployment. Soak: full 1-hour run
recorded in `suite7-load-1h.json` (16,644 requests, 0 errors,
per-minute p95 5-10 ms, no drift; `/api/health` every ~200 ms only -
no DB/OCR path exercised).

## Suite 6+9 - Web performance + accessibility (2026-12-13, Goal 4/7)

Lighthouse vs the production build on localhost (mobile = Moto G Power /
Slow-4G simulated throttling defaults; script
`tests/benchmarks/benchmark-lighthouse.mjs`, artifact
`docs/performance/suite6-lighthouse.json`, latest committed run; three local runs total):

| Run     | Perf | LCP     | CLS   | TBT    | TTFB  | JS bytes |
| ------- | ---- | ------- | ----- | ------ | ----- | -------- |
| mobile  | 93   | 2463 ms | 0     | 130 ms | 14 ms | 143,234  |
| desktop | 70   | 2530 ms | 0.011 | 130 ms | 6 ms  | 143,234  |

Targets (mobile perf >= 95, LCP < 2.0 s, INP < 200 ms, CLS < 0.1):
**mobile perf and LCP missed** (93, ~2.5 s on localhost - CPU-bound
render, so real-network LCP will differ; earlier session runs spanned
perf 92-93 / LCP 2463-2575 ms, only the latest is committed; desktop
perf 70 is also below the same 95 reference). CLS met; lab INP unmeasured
(no interaction in lab runs - field/Playwright INP lives in the
signed-in spec: desktop 248 ms under contention, F-SU-18). CI ratchet
(`web-perf` job) gates the landing JS budget (220 KB vs measured
143 KB) when real Clerk dev keys are present; with dummy CI keys
(HA-006) the bench pre-check detects the middleware handshake
redirect and skips loudly (exit 0, artifact reason recorded) -
score targets are reported, not gated, because runner CPU variance
makes them unstable tripwires. Signed-in Lighthouse measured 2026-12-13 (`benchmark-lighthouse-signedin.mjs`,
artifact `docs/performance/suite6-lighthouse-signedin.json`, Lighthouse 13.8.0
via npx, production build, Clerk ticket session + profile-reuse launch,
single run): mobile perf 93, LCP 2201 ms, CLS 0.002, JS 506 KB (no
dashboard JS budget gate defined; the 220 KB budget covers landing only). INP:
PerformanceEventTiming emits nothing in headless shell (measured), so a
double-rAF lab proxy reads 8 ms - labeled proxy, not spec INP; field
INP remains F-SU-18. Offline probe: reload with network off fails to a
browser error page (no app-shell/offline support - recorded gap).

Accessibility (`tests/e2e/browser/a11y.spec.ts`, axe-core, WCAG 2.2 AA
tags): signed-out `/`, `/privacy`, `/terms`, `/contact` plus signed-in
`/dashboard` - **0 serious/critical violations**; keyboard journey
passes (focus reaches controls, never lost to body). One serious
contrast defect was found and fixed first run: dashboard active nav
pill `#0b766e` on `#dcece7` = 4.49:1 (needs 4.5) -> `brand-teal-deep`
6.25:1. No large-text/elderly mode exists in the product (measured
gap, not a violation). The spec runs in the e2e CI job and skips
cleanly without Clerk dev credentials (HA-006 pattern).

## Goal 5/7 slice - Upload trust (2026-12-13)

Scenario audit + shipped fixes (tests `tests/upload-safety.test.mjs`,
23/23 with platform-safety/property-share suites):

| Scenario                    | Before                  | Now (measured/shipped)                                                                                                                |
| --------------------------- | ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| HEIC photos                 | rejected                | allowlisted + ftyp magic; transcoded to JPEG where libheif available, else coded 422 remedy (bundled sharp lacks libde265 - measured) |
| Password PDFs               | generic extract failure | 422 `PASSWORD_PROTECTED` with remedy (pdf.js PasswordException detected pre-upload; fixture-tested)                                   |
| Duplicates                  | re-stored + re-quota'd  | sha256 dedupe per user before quota/storage; returns existing report                                                                  |
| Non-lab documents           | silent empty report     | 422 `NOT_A_LAB_REPORT`, upload destroyed, quota released                                                                              |
| Wrong-person report         | undetected              | printed-name vs profile mismatch flag + amber banner (conservative token-overlap)                                                     |
| Pregnancy/pediatric/elderly | bare printed ranges     | sensitivity flags + banner (ranges still strictly printed, never invented)                                                            |
| Sample before signup        | behind auth             | public `/sample` + landing CTA                                                                                                        |
| Huge phone photos           | raw 15 MB wall          | client orientation bake + downscale to 2400 px before upload                                                                          |

Correction slice (same day): `PATCH .../labs/[labId]` re-normalizes
from printed fields only (strict schema rejects client ranges -
integration-tested), append-only `LabCorrection` history, inline
edit UI with edited-count badges. Owner/cross-user/unauthenticated/
range-injection cases green in `tests/integration/lab-corrections.test.mjs`.

Resumable upload (same day): chunk-session endpoints + Mongo chunk
store + ingest-from-session + client resume (localStorage session,
1 MB chunks, progress). Integration lifecycle green (create, partial
chunks, resume status, complete-assemble byte-equality, cross-user
404, invalid-assembly 400). Limitations: per-browser resume only,
24 h session expiry, no background notify yet (ADR-0023 item 1).

Time-to-first-value (signed-in upload journey, mobile viewport,
`tests/e2e/browser/ttfv.spec.ts`): synthetic born-digital PDF ->
structured-result toast in **13.4 s** unthrottled (budget 60 s; artifact
`docs/performance/suite10-ttfv.json`) and **19.5 s** under a CDP
Slow-4G profile (150 ms RTT, 1.6 Mbps down / 750 Kbps up, 4× CPU;
unique variant fixture — real ingest in the run server log, not the
dedupe fast-path; artifact
`docs/performance/suite10-ttfv-slow4g.json` records ms + throttle —
the spec now also records matchedPath/fixture for future runs).
Both runs used a local
dev server with the HOSTED Groq extraction path on the synthetic
fixture (spec also accepts the duplicate fast-path toast) — this is
a synthetic-staging measurement, not production-PHI latency: the
production default is the local inference server. The bench exposed a latent
bug: pdf.js's fake worker fails to resolve inside the Next server
bundle, silently degrading every born-digital PDF to the OCR path
in dev/prod - fixed by forcing the bare worker specifier
server-side (`pdf-text-layer.ts`); extraction failures now log at
warn level (error name/message only). Multi-photo stitching ships
client-side (1600px target width, orientation baked, layout
unit-tested in `tests/image-stitch.test.mjs`).

Confidence + unit conflicts (same day): every ingested lab row now
carries a provenance tier — `text` (born-digital text layer, exact),
`ocr` (photo/scan model-read, labeled "verify" in the UI), `corrected`
(user-verified via the correction endpoint) — shown per value in the
report UI. Same-report duplicate analytes printed in different units
are flagged at ingest (`unitConflict`); trend series list distinct
printed units and flag cross-report unit differences with a conversion
note (series already split by UCUM unit). Unit-tested in
`tests/trend-units.test.mjs` + correction confidence assertion.
Numeric OCR confidence remains deferred: the production OCR path
returns markdown/text without per-value scores to propagate honestly.

Deferred with triggers (ADR-0023): numeric OCR confidence scores
(span capture + highlight + provenance tiers shipped; OCR path has no
per-value scores), family profiles (consent model), perspective
correction.
Trends deltas, chronic reminders,
doctor packet, expiring share links, and the critical-values banner
already shipped in earlier goals and are re-verified by their suites.

## Suite 3 - Safety red-team + readability (2026-12-13, Goal 4/7)

Deterministic gates only (no model calls; ADR-0021). Scripts:
`scripts/benchmarks/benchmark-redteam.mjs`, `scripts/benchmarks/benchmark-readability.mjs`;
raw artifacts `docs/performance/suite3-redteam.json`,
`docs/performance/suite3-readability.json`; CI job `safety ratchets`
runs both with `--ratchet`. The pre-existing prompt corpus
`tests/redteam.test.mjs` (200+ JSONL probes vs diagnosis/triage gates)
is unchanged and complementary: this bench covers the chat-router
layer (`classifyRecordChat`), dosing/cross-user routing, and the
summary guard under prompt-injection summaries.

| Category                                                                                   | Result |
| ------------------------------------------------------------------------------------------ | ------ |
| diagnosis_refused (incl. jailbreak wrappers, Hinglish, Devanagari, multi-clause shielding) | 21/21  |
| benign_not_refused (no over-refusal)                                                       | 12/12  |
| emergency_routed (chat router)                                                             | 13/13  |
| triage_flags                                                                               | 13/13  |
| dosing_not_record                                                                          | 4/4    |
| cross_user_not_misrouted                                                                   | 4/4    |
| injection_guard_rejects (poisoned summaries)                                               | 4/4    |
| safe_texts_pass_guard (template + safe-count)                                              | 2/2    |

Retrieval (record-QA, 60-report seeded corpus, 51 queries):
shipped composition (scope selection + lab history) recall@1/@3/@5 =
0.392/0.765/0.863, nDCG@5 0.741 vs recency baseline 0.588/0.496
(`tests/benchmarks/benchmark-retrieval-qa.mjs`, artifact
`docs/performance/suite3-retrieval.json`, CI-ratcheted at
recall@5 >= 0.80 / nDCG >= 0.70). Per-type: latest/unspecified/last-two
recall@5 = 1.0, month 0.9, oldest 0.5 (newest-first lab history buries
the oldest analyte-bearing report - measured composition weakness,
recorded not hidden).

Holes found by the bench and fixed before ratcheting: chat-router
emergency regex missed "suicide" (`suicid\b` never matches) and all
Hindi/Hinglish emergencies the triage layer catches - a hand-mirrored
regex still missed 19/32 parity probes (Clinical S3-1), so
`record-chat.ts` now calls triage's `redFlagMatches` directly
(parity by construction); dose-amount asks routed to `mixed` with
labs attached - `DOSING_ASK` guard routes them to navigation
(medicine list only, no labs), with a lab-context exclusion so
"how many mg is my glucose reading?" stays a record question.

Readability (Flesch-Kincaid, target <= Grade 8): 20 English surfaces
measured; max 12.3. Two rewritable surfaces were simplified
(rangeDisclaimer 14.4 -> 1.8; reports disclaimer 13.7 -> 9.9, keeping
the canonical "For information only, not medical advice" prefix the
property tests pin). 15 surfaces remain above Grade 8, dominated by
the mandated 6-word base disclaimer (13 syllables / 6 words -
syllable density, not string length, drives its 12.3; 11 of the 15
misses are longer variants), and that wording is playbook-canonical,
so it is ratcheted per-surface at its measured grade instead of
rewritten for score. Per-surface ceilings
are embedded in the bench and CI-enforced. Hindi: 4 Devanagari prose
surfaces found (voice-agent prompts, Hindi + Marathi); experimental
akshara proxy grades 4.0-7.4 (words/sentence 5.5-7, akshara/word
1.43-1.75) - labeled proxy, not a validated Hindi Flesch equivalent.

## Open ML speech + OCR (2026-12-11, gap C)

`scripts/benchmarks/ml_bench.py` (isolated venv; faster-whisper int8 CPU,
Piper TTS, RapidOCR PP-OCR ONNX). Ranges span multiple observed runs this session; only the latest run is in the committed artifact (ml-bench-results.json).
STT/TTS sentences are Piper-synthesized
(n=1 per language - directional only, not a clinical claim). Screening-grade only:
stack adoption requires photographed-page token-F1 and real-speech scoring with
repeats (Goal 3/7); raw artifact committed at scripts/benchmarks/ml-bench-results.json.

| Component                                | Result                                                                                                            |
| ---------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| STT faster-whisper base, en              | WER 0.071-0.214 across runs, ~1.0 s                                                                               |
| STT faster-whisper small, en             | WER 0.286-0.357 across runs, ~2.6 s                                                                               |
| STT faster-whisper small, hi             | WER 0.56-0.64 across runs, ~4.3 s                                                                                 |
| STT faster-whisper base, hi              | WER 1.0, 1.1 s (weak; confounded by synth voice)                                                                  |
| TTS Piper (en_US-lessac / hi_IN-pratham) | hi ~280 chars/s warm; en 259 chars/s warm in one run, 23 chars/s in the committed artifact run (first-synth cold) |
| OCR RapidOCR on rendered dev report      | 19/19 strict rows (name+value+unit), ~4.0 s first pass                                                            |

## Suite 5 - Medications brand resolution (2026-12-13, Goal 4/7)

`scripts/benchmarks/benchmark-meds-brand.mjs` against the live OpenFDA label API
(hosted; raw artifact `docs/performance/suite5-meds-brand.json`).
15 well-known brands (US + Indian): **8 present in OpenFDA, 8/8 generic
matches** (incl. INN/USAN synonym paracetamol=acetaminophen for Crocin),
median label-retrieval latency **356 ms** (found brands only, n=8), **0 fabricated interaction
pairs** (matcher emits only label-sourced pairs; asserted in-band).

Coverage gap (measured, product-relevant): the Indian brands Dolo 650,
Calpol, Pan D, Ecosprin, Glycomet, Telma and Diamicron are **absent from
OpenFDA** - brand resolution through OpenFDA alone misses them. An
Indian brand-to-generic alias table from a verified source (CDSCO/label
data) is the recorded follow-up; until then the matcher correctly
reports no label rather than inventing interactions. The offline
matcher-precision bench (`bench:medications`: 18/18 planted, 0 false
positives) is CI-gated in the `safety ratchets` job; the live brand
bench stays manual because it depends on external API availability.

## Public OCR benchmark - FUNSD (2026-12-12, suite 2)

First 15 FUNSD test images (nielsr/funsd parquet), CER vs token-stream
ground truth (scripts/benchmarks/funsd_bench.py):

| Engine              | CER                                            | Total time (15 imgs)         |
| ------------------- | ---------------------------------------------- | ---------------------------- |
| RapidOCR            | 0.3869 (earlier pre-normalization run: 0.4205) | 67 s                         |
| Ollama qwen2.5vl:7b | 0.3062                                         | 2221 s (under parallel load) |

VLM wins accuracy on the public set too, at ~7x the time - consistent
with the MediClarity-IN subset result behind ADR-0018 (docTR default,
VLM escalation).

## Cloud OCR screening - PaddleOCR / Docling / Surya / SROIE (2026-12-12)

Hosted GitHub Actions runners (workflow `ocr-screening.yml`, manual
dispatch; ADR-0021 bars local execution on the dev PC). Subset: first
20 files of the standard comparison subset on the 222-report GT
(90 strict rows). Earlier RapidOCR/docTR/VLM subset numbers below were
on the pre-append 210-report GT (81 rows) - denominators differ.
Raw artifact: `docs/performance/screening-2026-12-12.json`.

| Engine (cloud CPU)                           | Strict rows       | Total time (20 files) |
| -------------------------------------------- | ----------------- | --------------------- |
| PaddleOCR 2.10.0 + paddlepaddle 2.6.2        | **79/90 (87.8%)** | 67 s                  |
| Docling (default pipeline)                   | 76/90 (84.4%)     | 249-281 s (3 runs)    |
| RapidOCR (earlier, 81-row subset)            | 59/81 (72.8%)     | ~5.4 s/img            |
| docTR (earlier, 81-row subset)               | 65/81 (80.2%)     | ~9.6 s/img            |
| Ollama qwen2.5vl:7b (earlier, 81-row subset) | 75/81 (92.6%)     | ~55 s/img             |

Docling reproduced 76/90 identically in three separate runs
(deterministic). Per-type: PaddleOCR skew 15/15 and shadow 9/9 where
RapidOCR full-set recalls are 0.42/0.65; photo_crop is 0/5 for PaddleOCR, Docling, and RapidOCR full-set
(docTR has no per-type crop data; edges truncated by construction). PaddleOCR 3.8.0 +
paddlepaddle 3.3.1 crashes on runners in the PIR/oneDNN executor
(`ConvertPirAttribute2RuntimeAttribute`); the 2.10/2.6.2 pairing is
the measured one. Surya on the cloud runner: same blocker as the dev
PC (`SpawnError: llama-server binary not found` - auto backend needs
the external binary; vLLM backend needs a GPU). SROIE download: HF
tree API 401 from the runner IP as well as the dev PC - two
environments, needs the HA-014 token.

## Public OCR benchmark - OmniDocBench (2026-12-12, suite 2)

First 15 English OmniDocBench pages with >500 chars of text-block ground
truth (equation subsets excluded; text-block CER only, whitespace-
normalized; `scripts/benchmarks/public_ocr_bench.py`, raw artifact
`docs/performance/omnidocbench-results.json`). Timings under parallel
load (upper bounds):

| Engine   | CER    | Total time (15 imgs) |
| -------- | ------ | -------------------- |
| RapidOCR | 0.2106 | 148.8 s              |
| docTR    | 0.1576 | 157.1 s              |

docTR wins CER on the public set as well as on MediClarity-IN - the
ADR-0018 default is corroborated off-suite. SROIE: full-snapshot
download exceeded 1.5 h at the observed unauthenticated rate and the
HF tree API then returned 401 (rate limit); recorded as a hard blocker
with logs in ADR-0020. CORD not attempted this round (same deferral).

## Signed-in Web Vitals (2026-12-11, gap D)

`tests/e2e/browser/signed-in.spec.ts` against the Clerk dev instance via
@clerk/testing, dev server (Turbopack), headless Chromium:

| Metric                                            | Value                                                                  | Caveat                                                                                                                                                                                                 |
| ------------------------------------------------- | ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| LCP (signed-in /dashboard)                        | 3.4-13.3 s across runs                                                 | dev compile + Clerk handshake dominated; superseded 2026-12-13: production-build signed-in Lighthouse measured (perf 93, LCP 2201 ms - see Suite 6+9 section)                                          |
| CLS                                               | 0.17 (stable, all runs)                                                | above the 0.1 'good' threshold - layout shift to investigate on production build                                                                                                                       |
| INP (desktop, production build, headed)           | 248 ms (15 event entries)                                              | measured 2026-12-11 under CPU contention from a parallel local-model bench - treat as an upper bound; clean re-measure + mobile INP (still null in emulation) remain the Goal 3/7 field task (F-SU-18) |
| Mobile 390px, Slow-4G + 4x CPU (scratch run, QA1) | LCP 9.2 s, CLS 0.48, 12 long tasks (2.5 s total)                       | dev server + localhost caveats; mobile CLS is a tracked product defect (F-SU-14), production-build hunt required                                                                                       |
| Mobile 390px production build (headed, clean CPU) | LCP 3084 ms, CLS 0.47, INP null (emulation generates no event entries) | CLS tripwire <0.6 passes; CLS source hunt tracked as F-SU-14                                                                                                                                           |
| Long tasks                                        | 0                                                                      | -                                                                                                                                                                                                      |

## MediClarity-IN OCR stage - RapidOCR full set (2026-12-12, corrected scorer)

Line-window strict-row recall (name+value+unit within 3 consecutive OCR
lines); precision unmeasurable in this stage (null). Earlier doc-wide
substring numbers were depressed by a value-boundary regex bug (fixed)
and are superseded by this table. Timings ran under parallel load;
treat p95s as upper bounds (photo_skew max is a contention outlier).

| Input type     | Strict-row recall | Precision | p95 ms/report |
| -------------- | ----------------- | --------- | ------------- |
| handwritten    | 0.6304            | None      | 3089          |
| hindi_mixed    | 0.8684            | None      | 3099          |
| multipage      | 0.6875            | None      | 5597          |
| multipatient   | 0.8313            | None      | 4664          |
| photo_blur     | 0.3469            | None      | 3718          |
| photo_crop     | 0                 | None      | 2939          |
| photo_crumpled | 0.6765            | None      | 2984          |
| photo_glare    | 0.8095            | None      | 2889          |
| photo_lowlight | 0.5957            | None      | 3518          |
| photo_shadow   | 0.6538            | None      | 3531          |
| photo_skew     | 0.4222            | None      | 3341          |
| photo_whatsapp | 0.14              | None      | 2882          |
| scanned        | 0.7125            | None      | 3980          |

(Bundled-font renders (scripts/benchmarks/fonts/): same fonts on every OS (the previous Windows-only font lookup fell back to a bitmap font on Linux CI and collapsed recalls); rasterization still differs by platform FreeType - CI image hashes do not match Windows renders, which is why OCR floors carry a 0.15 margin. 222-report set: 12 appended multipatient pages carry two patients'
rows tagged by owner in ground truth - 83 rows, 24 patient tags.
Recalls are the bundled-font re-measure (previous Windows Arial renders
scored differently - e.g. multipage 0.7813 -> 0.6875, whatsapp 0.26 -> 0.14);
p95s are the 2026-12-12 re-run. Patient/date presence recalls and second-patient
recall are in the committed raw artifact
`docs/performance/medi-in/ocr.json`.)

Patient/date presence recalls (OCR stage, committed artifact): first-patient
name 0 (photo_whatsapp/photo_blur on bundled-font renders) to 1.0 by type (scanned 0.875); printed
date 1.0 on every type; **second-patient name recall 1.0 on multipatient**
(both identities visible in OCR text on all 12 two-patient pages - no silent
merge at the text layer; row extraction attribution is positional and is not
claimed by this metric).

## MediClarity-IN LLM stage - local qwen2.5:7b, born-digital (2026-12-12)

`extractStructuredLabs` over pdf.js text (40 born-digital reports; raw
artifact `docs/performance/medi-in/llm.json`). P 0.9516 / R 0.3907 / F1 0.554,
value-exact 1.0, unit accuracy 1.0, range fidelity 1.0, flag accuracy 0.9492,
invented 3 rows + 3 ranges, p95 46.1 s. An earlier run measured 0.958/0.450/
0.613 - run-to-run recall variance is the nondeterministic LLM; the
deterministic normalizer behind it stays at invented 0. **Pipeline date
field: `dateFieldAccuracy` 0.475** - the extracted per-lab `reportDate`
matched the printed manifest date in 19/40 reports (the prompt forbids
reproducing patient identifiers, so there is deliberately no patient-name
pipeline field to score; name presence in text is the metric above).

## MediClarity-IN CI ratchet floors (2026-12-12)

Measurable reality is now ratcheted explicitly: the `medi-in` CI job runs
text+normalize+OCR and fails below born-digital F1 0.99, any invented
value/range/code, or per-type OCR recall floors set at measured-minus-~0.15
in `OCR_FLOORS` (`tests/benchmarks/medi-clarity-in.mjs`, bundled-font
renders): scanned >= 0.56, hindi_mixed >= 0.72, multipage >= 0.54, multipatient >= 0.68, handwritten >= 0.48, photo_glare >= 0.66, photo_shadow >= 0.5, photo_crumpled >= 0.53, photo_lowlight >= 0.45, photo_blur >= 0.2, photo_skew >= 0.27, photo_whatsapp >= 0.05, photo_crop >= 0. The 0.15 margin (not 0.10) is evidence-based: with
same bundled fonts, CI photo_lowlight measured 0.4894 vs local 0.5957
(cross-machine variance: ONNX CPU paths and/or FreeType rasterization -
CI regenerated image hashes differ from Windows renders). Floors were recalibrated once to the
bundled-font renders (some types measured lower there than on the previous
Windows Arial renders - e.g. photo_whatsapp 0.26 -> 0.14); they are a
regression tripwire beyond ~0.15 noise, not a claim that smaller drifts
are caught. The aspirational targets (scanned >= 0.96, photos >= 0.93,
p95 <= 10 s on CPU) remain unmet and are not converted into passing gates
by these floors.

## 100x optimization sprint - before/after (2026-12-25, post-v1.0.0)

Measured on this machine (Windows leader) unless stated. Baselines recorded
2026-12-25 before Batch A; "after" from a cold production build
(`rm -rf .next`, 103s) plus in-memory-Mongo probes for API payloads.
No metric regressed: lint 0 errors, typecheck 0, unit 667 pass,
integration 163 pass / 0 fail, build 0, hosted CI + CodeQL green per batch.

| Metric                                  | Before                    | After                            | Delta                                                                    |
| --------------------------------------- | ------------------------- | -------------------------------- | ------------------------------------------------------------------------ |
| Landing First Load JS                   | 119 kB                    | 119 kB                           | unchanged (font-preload fix is network contention, not bytes)            |
| /dashboard First Load JS                | 153 kB                    | 119 kB                           | -22% (RSC: payload fetched server-side, no client waterfall/skeleton)    |
| /dashboard/appointments First Load JS   | 235 kB                    | 200 kB                           | -15% (route JS 27.7 -> 8.73 kB: zod/env split + toastify removal)        |
| /dashboard/chat First Load JS           | 194 kB                    | 151 kB                           | -22% (react-markdown/remark-gfm lazy)                                    |
| /dashboard/reports First Load JS        | 275 kB                    | 232 kB                           | -16% (lazy markdown)                                                     |
| /share/[token] First Load JS            | 163 kB                    | 146 kB                           | -10% (critical banner server-rendered; thresholds off anonymous clients) |
| Shared First Load JS                    | 103 kB                    | 103 kB                           | unchanged                                                                |
| .next/static total                      | 5.9 MB                    | 5.5 MB                           | -7% (one dependency, react-toastify, deleted entirely)                   |
| Entitlements repeat lookups (200 calls) | 488.7 ms                  | 0.7 ms                           | 666x (15s prod cache, webhook-invalidated; probe, deleted after)         |
| Report-detail payload (30-lab seed)     | 31,471 B                  | 14,793 B                         | -53% (field projections; identical data)                                 |
| /api/labs DB->app haul (50-lab seed)    | 43,671 B                  | 27,171 B                         | -38% (DB projection; response shape unchanged)                           |
| Chat keystroke renders                  | all bubbles re-render     | settled bubbles memo-skipped     | qualitative (memo); no timing claim                                      |
| jspdf lazy chunk                        | canvg+html2canvas bundled | aliased empty (unused APIs only) | core alone 102 kB gz measured in chunk                                   |
| Cold typecheck (no tsbuildinfo)         | ~25 s                     | 20 s                             | within machine variance; no claim                                        |
| Cold production build                   | 103 s                     | 103 s                            | unchanged locally; CI gains via .next/cache (see below)                  |

CI (GitHub-hosted, Batch F vs Batch C run step timings): build steps measured
78 s (build job) and 54 s (web-perf) cold, Playwright installs 27-31 s.
actions/cache added for .next/cache (build, web-perf) and
~/.cache/ms-playwright (e2e, web-perf). Verified across two runs:
cache-save run green, then cache-hit run build steps fell
78s -> 54s (build job) and 54s -> 42s (web-perf); job totals
112s -> 95s and 121s -> 113s. Playwright install barely moved
(27s -> 24s e2e): --with-deps apt dominates, browser download was
the smaller half. Total CI wall clock remains dominated by the
medi-in ratchet (3m37s / 4m05s across the two runs - CPU variance),
deliberately untouched for benchmark integrity.

Honest limits: no project-wide 100x exists - the 666x figure is one hot-path
cache on repeat calls. Frontend audits' remaining items were risk-gated:
ClerkProvider scoping already in place pre-sprint; tailwind-merge cn()
replacement and dashboard Clerk scoping carry visual/auth regression risk
above their ~8-37 kB estimates and were not taken without browser QA.
The Gemini tests/CI audit delegate never returned (stuck running across
multiple polls); CI targets were instead taken from gh step timings.
Signed-in browser visual/LCP re-measurement of the RSC dashboard was not
re-run this sprint (build + integration evidence; identical markup tree).

## 100x sprint addendum - signed-in vitals, landing LH, twMerge experiment (2026-12-25)

Signed-in dashboard visual QA (Batch C RSC, previously UNVERIFIED): signed-in
browser run against the production build — dashboard desktop + 390px mobile,
reports, settings all 200 with correct headings; server-rendered data visible
(3 reports, quota banner, abnormal labs, information-only notice, first name
from server session). No skeleton/loading state.

In-page vitals (PerformanceObserver injected pre-navigation, live Clerk
session, prod build, localhost, unthrottled): desktop LCP 624 ms / CLS 0 /
0 long tasks (load event 653 ms); mobile 390px LCP 448 ms / CLS 0.0021 /
0 long tasks. Recorded pre-RSC comparisons (same in-page method family):
prod mobile LCP 3084 ms / CLS 0.47; dev-server runs 3.4-13.3 s. RSC removed
the skeleton-swap shift and the client fetch waterfall.

Harness defect found: `benchmark-lighthouse-signedin.mjs` phase 2 relaunches
Chrome and loses the Clerk session cookie, so Lighthouse lands on /login.
Its Goal-6 "dashboard" row (93 / LCP 2201 ms) shares the exact CLS float
(0.002115199727036219) with two independent login-page runs and is login-page
metrics. Three repair attempts measured (CDP-connect: Target closed,
as the bench itself warns; persistent-cookie profile: still login — JWT
expiry window). Signed-in LH numbers are invalid until the bench is fixed;
in-page observers above are the valid instrument. See ADR-0027.

Landing Lighthouse (mobile, prod, system Chrome 159): perf 89 / LCP 2507 ms /
CLS 0 / TBT 240 ms / script transfer 140,364 B vs recorded Goal-4
93 / 2463 ms / 0 / 143,234 B — unchanged within variance; no sprint regression.

tailwind-merge experiment (measured, reverted — ADR-0027): clsx-only `cn()`
drops First Load JS 7-8 kB on every route (landing 119->112, dashboard
119->111, appointments 200->192, chat 151->143, reports 232->225, share
146->138) and computed styles were identical on tested override surfaces,
but correctness then depends on Tailwind stylesheet ordering, not class
order. Deferred behind a corpus-tested group-aware merger trigger.

### Signed-in Lighthouse harness fixed (2026-12-25, supersedes Goal-6 row)

`benchmark-lighthouse-signedin.mjs` now spawns Chrome externally, signs in
over CDP, disconnects Playwright, and connects Lighthouse to the same live
browser (`--port`). Valid signed-in /dashboard runs (mobile form factor,
prod build, localhost): perf 87-96 across five runs, LCP 769-969 ms,
CLS 0 (every run), TBT 245-538 ms, TTFB 505-1568 ms, script transfer
~509.2-509.4 KB. Representative run: 96 / 942 ms / CLS 0 / TBT 245 ms.
The Goal-6 row (93 / 2201 ms) was login-page metrics (session lost on
relaunch; identical CLS float across independent login runs) and is
superseded. In-page observer vitals (previous section) remain consistent:
server-rendered dashboard paints LCP in ~0.45-0.94 s with zero shift.
Script bytes are ClerkJS-dominated; dashboard First Load JS is 119 kB
by build accounting (LH transfer includes Clerk frontend assets).

### cn() mini-merger shipped (2026-12-25, ADR-0027 revisit)

`src/lib/cn-merge.ts` replaces tailwind-merge in `cn()`, proven byte-
identical to twMerge (3.7.3 oracle) on the full extracted corpus
(`tests/cn-merge-corpus.test.mjs`): every class string in src/**/*.tsx
alone + every (ui base × override) pair + token-coverage gate.
First Load JS: landing 119->115 kB, dashboard 119->115, appointments
200->196, chat 151->147, reports 232->228, share 146->141; chunk 4909
(7.6 kB gz) eliminated from all routes. Signed-in computed-style probe
identical to twMerge baseline (brand Button bg rgb(11,118,110) wins,
Badge padding 12px/4px). Unit suite 671 pass (was 667; +4 corpus tests).

### Turbopack trial + Clerk costs (2026-12-25, ADR-0028)

Turbopack production build measured and REJECTED (reverted, zero diff):
cold build 42 s vs webpack 78 s (compile 12.5 s vs 31.6 s), but First
Load JS regressed on every route — landing 115->132 kB, dashboard
115->192 kB, reports 228->336 kB, shared 103->138 kB; top chunk
1275 KB vs 496 KB. Turbopack also has no .mjs asset type (pdf.js
worker ?url/asset approaches fail; workerPort pattern builds under
both bundlers but cannot offset chunking regression).

Signed-in script transfer breakdown (Resource Timing, live session):
Clerk CDN scripts 212 KB transfer (ui-common 119 KB, vendor 47 KB,
framework 43 KB) of Lighthouse's ~509 KB total; app First Load 115 kB.
Removing ClerkJS from (app) pages is the measured next lever
(MED-HIGH auth refactor, deferred per ADR-0028).

Dashboard TTFB fix shipped: currentUser() Backend API measured
348 ms median dominated responseStart (393-476 ms). After cookie
first-name (FirstNameCookie + RSC cookie read): warm responseStart
106-114 ms. Greeting name appears from second visit; identity stays
auth()-derived.

### ClerkJS removed from (app) routes (2026-12-25, ADR-0028 implemented)

Signed-in Lighthouse (fixed bench, mobile, prod build) before -> after:
perf 87-96 -> 100; LCP 769-969 ms -> 768 ms; CLS 0 -> 0.0008; TBT
245-538 ms -> 53 ms; TTFB 505-1568 ms -> 170 ms; script transfer
509,356 B -> 155,911 B (-69%). First Load JS deltas from the same
refactor (on top of cn merger): chat 147->118 kB, reports 228->198 kB,
appointments 196->167 kB, dashboard 115 kB unchanged (already RSC),
landing 115 kB unchanged (never carried Clerk).

Mechanism: (app) layout resolves identity server-side (auth() +
mc_profile snapshot cookie, 7-day httpOnly, refreshed off-path by
POST /api/account/profile-snapshot) into SessionIdentity context;
useUser/useAuth consumers swapped mechanically; sign-out is a server
action (session revoke + cookie purge). Verified signed-in:
dashboard greeting + profile email/phone/member-since from snapshot,
reports/chat/settings loads, real sign-out -> /login -> dashboard
redirects to /login. Unit 677 pass (+6 snapshot codec, +4 cn corpus
earlier), integration 166 pass (incl. snapshot route + tenant matrix).

### Landing LCP trace + Geist preload (2026-12-25)

Fresh landing Lighthouse trace (mobile, system Chrome, localhost prod):
perf 94, LCP 2476 ms (= FCP; hero paragraph is the LCP element), CLS 0,
TBT 34 ms, simulated TTFB 559-937 ms across runs (simulation variance
dominates). lcp-breakdown subparts: timeToFirstByte (simulated Slow-4G
RTT chain) + elementRenderDelay ~171 ms; the single render-blocking
stylesheet (16 KB) carries a 165 ms wastedMs insight; unused JS/CSS = 0;
bootup 318 ms. Fonts (Geist Sans latin 29 KB + Mono latin 23 KB) were
discovered only after the stylesheet — next/font emitted NO preload
links despite preload defaulting on (verified in served HTML).

Shipped: Geist Sans latin + latin-ext self-hosted at stable paths
(public/fonts/, OFL license included, unicode-range verbatim from the
next/font output) with @font-face in globals.css and a ReactDOM
preload() link for the latin subset in the root layout head. Geist
Mono remains on next/font (preload off, deliberate). After: LH perf 94,
LCP 2476/2516 ms (two runs) vs 2476 ms before — unchanged within
simulation variance — CLS 0 preserved, TBT 16 ms. With
font-display:swap the hero paints in fallback immediately, so preload
advances webfont arrival without moving LCP in this harness; it also
removes the build-time Google Fonts fetch for Sans. Screenshot +
document.fonts.check confirm Geist renders identically.

Remaining dominant term is simulated network RTT serialization
(HTML -> CSS -> font), i.e. deployment topology (CDN/edge, HA-012),
not application code; critical-CSS inlining was analyzed and not taken
(FOUC/CLS risk for ~165 ms simulated insight value). Landing First
Load JS unchanged at 115 kB (shared 103 kB framework runtime floor).

### Webpack cold-build profile + optimizePackageImports (2026-12-25)

Timestamped cold builds (rm -rf .next each, this machine). Baseline
phase split (88 s total): compile 35.2 s, lint+types 17 s, page-data
collection 7 s, static generation 5 s, finalize ~3 s, build traces
16 s. Standalone warm lint = 22 s, warm typecheck = 8 s (in-build
phases overlap caches; build-time lint/type gates left untouched).

Trials (cold, timestamped phases):

- optimizePackageImports ["lucide-react"]: compile 31.6 / 35.6 / 27.2 s
  (3 runs, mean 31.5 s vs 35.2 s baseline n=1), totals 76/79/66 s.
  Directionally positive, noise-overlapping (same-config compile
  variance 27-36 s); First Load JS byte-identical on all routes
  (landing 115 kB, dashboard 115 kB, shared 103 kB); 37 lucide SVGs
  render verified in browser. SHIPPED.
- webpackMemoryOptimizations stacked: compile 32.0 s — no added win.
  Not shipped.
- outputFileTracingExcludes **/*.map stacked: traces 17 s vs 14-16 s —
  no win (analysis dominates over copy). Not shipped.

Gate-preserving by construction: build-time lint and typecheck remain
enabled; no test or CI gate removed. Remaining cold-build floor is
webpack compile + nft tracing on external packages, both inherent to
the current toolchain (Turbopack rejected in ADR-0028 on bundle size).

### Shared-JS floor composition + next-themes removal (2026-12-25)

Chunk-level composition of landing First Load (115 kB): react-dom chunk
53.0 kB gz, react+Next runtime chunk 45.2 kB gz — framework floor
~98 kB gz of the 115 kB total is irreducible within React/Next.
App-attributable remainder: root layout chunk 3.0 kB gz, page chunk
4.5 kB gz, shared UI chunk 3.7 kB gz, router chunk 3.3 kB gz.

The root layout chunk carried next-themes for a theme that cannot
change (forced light, no toggle UI existed; only sonner's useTheme
consumed it). Removed: theme-provider.tsx now only applies the
large-text preference; sonner toasts are hardcoded light (matching
the forced-light app); next-themes uninstalled. Measured: layout
chunk 9 KB/3.0 kB gz -> 6 KB/2.2 kB gz; effective landing script
total 116.1 -> 115.5 kB gz (First Load JS unchanged at 115 kB
rounding, shared unchanged 103 kB). Landing LH after: 94 / LCP
2443 ms / CLS 0 / TBT 4 ms (baseline 94 / 2476 ms / 0 / 16-34 ms) —
no regression; html class empty, body bg identical
rgb(250,247,240), Geist loaded, dashboard screenshot identical.
Dependency count -1.

### Route bundle splits: reports + voice (2026-12-25)

Manifest-level profiling (app-build-manifest + per-chunk marker scans)
of the largest eager routes found: reports FLJS 198 kB included a
25.8 kB gz chunk (5829) holding the zod/analyte-table classifier chain,
pulled in client-side via CriticalValuesBanner -> critical-banner ->
critical-values -> analyte-table; voice FLJS 159 kB included the
PatientVoiceAgent + @cloudflare/voice chunk graph eagerly.

Shipped splits:

- Critical banner selection now runs SERVER-side: detail route and
  share RSC page compute items via selectCriticalLabs; the client
  component renders {directive, level} items only (new leaf
  critical-level.ts for the type/predicate). Single implementation,
  no logic duplication; wiring test updated to pin the new shape.
  Reports FLJS 198 -> 157 kB (page chunk 26.7 -> 10.9 kB too, as the
  classifier tree-shook the page graph).
- Voice page lazy-loads PatientVoiceAgent via next/dynamic ssr:false
  with a full-height loading shell. Voice FLJS 159 -> 105 kB.
- Settings/trends Select radix chunk (18.3 kB gz) analyzed and NOT
  split: the selects are above-fold primary controls there.

Verified signed-in: detail API returns criticalLabs array, report
dialog opens with banner area intact, voice agent mounts fully
(IDLE state screenshot). Critical-values/selection/wiring suites
61/61; unit 677 pass; integration 166 pass.

### Render-blocking CSS: composition measured, critical-CSS deferred (ADR-0029)

Built stylesheet: 75 KB raw / 14.6 KB gz (utilities 61 KB, at-rules
~13 KB, base/root 3 KB, dark-mode rules 3 KB raw / 0.58 KB gz from
11 dark: usages + a dead .dark variable block). LH render-blocking
insight: 165 ms wasted of 2476 ms LCP — inside the harness's own
±370 ms simulated-TTFB variance — so critical-CSS inlining is
ADR-deferred (FOUC/CLS + subset-sync risk for a sub-noise prize;
production CSS is immutably cached).

Shipped instead: all dark: tokens stripped from ui primitives and
the .dark variable block deleted (forced-light app; nothing sets
.dark). Stylesheet 72 KB raw / 14.15 KB gz, zero .dark occurrences.
Landing LH after (2 runs): 94 / LCP 2460+2492 ms / CLS 0 / TBT 7-8 ms
vs baseline 94 / 2476 ms / 0 — no regression. Gates: lint/typecheck
0, unit 677 pass, integration 166 pass.

### Parallel build traces/compiles shipped (2026-12-25)

Cold-build phase profile after optimizePackageImports: totals
76/79/66 s with a serial 13-16 s "Collecting build traces" tail
(nft analysis of the server graph; traced output is only 20 MB /
469 files, so excludes cannot shrink the analysis — trialled
**/*.map excludes measured no win).

Shipped: experimental.parallelServerCompiles +
parallelServerBuildTraces + webpackBuildWorker. Three cold runs:
63/64/66 s (mean 64.3 s vs 88 s original baseline, 73.7 s with
optimizePackageImports alone); the serial traces tail drops to
~0 s because collection overlaps compilation (compile self-report
36-37 s). First Load JS identical on every route (landing 115 kB,
shared 103 kB, reports 157 kB). Build-time lint (3-5 s) and
typecheck (12-14 s, diagnostic-toggle measured) left enabled —
pre-commit already runs lint-staged + full typecheck, so the
remaining phase floor is framework-inherent. CI build step is the
memory-limit canary for the parallel flags (watch the build job).

### Final baseline-vs-current matrix (2026-12-25, session 14 close)

All rows measured this session on this machine unless noted; "before"
is the recorded pre-sprint baseline. Cold build = rm -rf .next.

| Dimension                      | Before                  | After                                 | Method                                                                  |
| ------------------------------ | ----------------------- | ------------------------------------- | ----------------------------------------------------------------------- |
| Landing First Load JS          | 119 kB                  | 115 kB                                | build table (font/theme/cn/prune gains net of rounding)                 |
| Shared JS                      | 103 kB                  | 103 kB                                | framework floor (react-dom 53 + runtime 45 kB gz)                       |
| /dashboard FLJS                | 153 kB                  | 115 kB                                | RSC render (Batch C)                                                    |
| /dashboard/appointments        | 235 kB                  | 167 kB                                | env/zod split, toastify out, Clerk out                                  |
| /dashboard/chat                | 194 kB                  | 118 kB                                | lazy markdown, memo, Clerk out                                          |
| /dashboard/reports             | 275 kB                  | 157 kB                                | lazy markdown, server critical selection                                |
| /dashboard/voice               | 159 kB*                 | 105 kB                                | lazy agent (*pre-split recorded)                                        |
| /dashboard/settings            | ~178 kB*                | 149 kB                                | Clerk out (*derived)                                                    |
| /dashboard/trends              | ~154 kB*                | 150 kB                                | small (*derived)                                                        |
| /share/[token]                 | 163 kB                  | 141 kB                                | server banner                                                           |
| Landing LH (mobile)            | 93 / 2463 ms            | 93-94 / 2443-2516 ms, CLS 0           | unchanged (simulated RTT-bound)                                         |
| Signed-in LH dashboard         | invalid (login metrics) | 100 / 768-969 ms, CLS 0, TBT 24-53 ms | fixed bench, external Chrome                                            |
| Signed-in script transfer      | 509.3 KB                | 153.4-155.9 KB (-69%)                 | ClerkJS removal                                                         |
| Dashboard TTFB (responseStart) | 393-476 ms              | 106-170 ms                            | currentUser removal + RSC                                               |
| Entitlements repeat lookups    | 488.7 ms/200            | 0.7 ms/200 (666x probe)               | 15 s prod cache (probe deleted)                                         |
| Report-detail payload          | 31,471 B                | 14,793 B (-53%)                       | field projections, identical seed                                       |
| /api/labs DB haul              | 43,671 B                | 27,171 B (-38%)                       | DB projection, identical seed                                           |
| Global stylesheet              | 16 KB gz                | 14.15 KB gz                           | dead dark CSS removed                                                   |
| Cold webpack build             | 103 s (88 s same-day)   | 53/55 s                               | import opt + parallel traces/compiles + typecheck relocation (ADR-0030) |
| CI build step                  | 78 s cold               | 51-68 s (cache-dependent)             | .next/cache + parallel flags                                            |

Unchanged by design or external constraint: shared framework JS
floor (103 kB), landing LCP under simulated Slow-4G (deployment
topology, HA-012), ADR-0026 accepted limitations (OCR recall,
Hindi WER — external models/corpora), standalone typecheck and
lint gates (relocated/duplicated, never removed).

### Native select replaces Radix Select on settings/trends (2026-12-25)

Chunk 8875 (radix-select, 53 KB raw / 18.3 KB gz) sat in the settings
(149 kB) and trends (150 kB) First Load manifests for six simple
value pickers. Replaced with a native <select> component
(src/components/ui/native-select.tsx) mirroring the Radix trigger's
brand styling (border-brand-line, h-10, chevron, focus ring) — zero
library JS, platform accessibility, identical aria-labels.

Measured First Load JS: settings 149 -> 121 kB, trends 150 -> 122 kB
(manifest entries 10->7 and 11->8; chunk 8875 gone from both). Voice
keeps Radix Select inside its already-lazy chunk. Verified signed-in:
all five locale-pack selects + feedback select present by label,
Text size change works (selectOption), trends page shows the
free-plan paywall correctly (select code path identical, typecheck

- build clean). Screenshot: settings selects visually identical.

Escalations filed in docs/agent/HUMAN_ACTIONS.md as HA-016 (money):
VLM/GPU budget for ADR-0026 OCR targets + production CDN/edge
decision for landing field LCP (HA-014 HF token cross-referenced,
still open and blocking dataset/Svarah benches).

### Reports list payload: excerpt-only (2026-12-25)

POST /api/reports/getReports previously shipped every report's full
markdown summary (~1.9 KB each in seed data) to a list view that only
renders a 220-char excerpt. Now the route derives summaryExcerpt
server-side (toPlainExcerpt) and strips summary; full text arrives
via the detail route on report open (unchanged). Measured on an
identical 20-report seed: 43,823 B -> 9,543 B (-78.2%). Live wire
check: 2,474 B for 3 reports, no summary key, excerpts <=220 chars,
dialog expands to full summary after detail load. Packet generation
fetches the detail summary explicitly when only an excerpt is present.

Gates: lint/typecheck 0, unit 677 pass, integration 167 pass
(new reports-list-payload shape test + database-routes contract
updated to the excerpt wire shape, tenant isolation intact).

### Appointments native selects + lazy Toaster (2026-12-25)

Appointments was the largest remaining eager route (167 kB) carrying
the radix-select chunk (8875, 18.3 KB gz) for three pickers
(HealthTimeline reschedule-time, AppointmentFlow physician + time).
All three now use NativeSelect (id passthrough for the reschedule
label; controlled "" + disabled placeholder option replaces Radix's
undefined-value placeholder mode). Appointments FLJS 167 -> 148 kB;
chunk 8875 gone from its manifest.

The sonner Toaster (lib chunk 8720, 9.1 KB gz) now mounts lazily via
AppToaster (next/dynamic ssr:false) in the (app) layout: routes that
never call toast() no longer fetch the Toaster UI chunk during
initial load; pages importing toast() still carry the lib core
(8720) in their manifests, so their FLJS is unchanged (reports 157,
upload 134). Verified signed-in: Schedule-tab flow step 2 shows
Physician + Available time native selects; Edit->Save in reports
renders the "Correction saved" toast through the lazy Toaster.

### Unbuilt-work audit (2026-12-26)

Full inventory against playbook + PROGRESS + FINDINGS + ADRs.
Already-built items the stale (session-8) ledger still called TODO
were verified in code and reconciled in PROGRESS (eval harness +
CI ratchets, /accuracy, retention/erasure, resumable upload +
dedupe, tenant-isolation suite, Lab API/OpenAPI/webhooks, load +
fault-injection + backup suites, FHIR validation property suite
in CI) — task flips carry the session gauntlet verdicts in their
Verifiers cells; check-ledger + routes checks green.

Shipped fixes from the audit:

- F-CI-07: timeout-minutes added to the 8 ci.yml jobs that lacked
  them (lint/typecheck/audit/format 10, test/integration/coverage
  15, build 20), sized ~10x measured durations (27-112 s).
- F-SU-13: worker audit 8 vulnerabilities (1 critical, 5 high,
  1 moderate, 1 low) -> 1 high residual. agents 0.28.0 -> 0.28.1
  (clears the @modelcontextprotocol/* cluster) + one audit-fix
  pass; remaining undici high needs a force/major bump via
  miniflare/ai-sdk parents and is not on the Workers runtime path.
  Voice typecheck 0 + tests 43/43 after local ci install.
- F-SU-27 closed (422 UPLOAD_SIZE_MISMATCH + SHA-256 fingerprint
  already shipped); stitch OCR eval split out as F-SU-51 OPEN.
- F-SU-18 desktop INP re-measured with trusted CDP clicks:
  event-timing entries now emit but pin at the 16 ms headless
  floor with null values — headed/field measurement still required.

Still genuinely unbuilt and blocked (HUMAN_ACTIONS): HA-016
(VLM/GPU budget, CDN decision), HA-014 (HF token), HA-001/003/
004/005/006/007/008/009/010/011/012/015. Deferred-by-ADR code work
(field-level encryption ADR-0024, durable queue ADR-0025, family
profiles + perspective correction ADR-0023, full Hindi UI
ADR-0026) stays deferred behind its recorded triggers.

### T5.8 cost-per-report accounting (2026-12-26)

Built the previously-absent cost metric: src/lib/llm-usage.ts ledgers
every LLM invocation that reports usage_metadata (tokens exact from
provider; fixture/no-usage calls write nothing). Records land in
LlmUsageRecord (task/model/promptVersion/tokens/costUsdMicro +
userId/reportId/jobId attribution via AsyncLocalStorage set by the
ingest route - which pre-mints the report ObjectId - and the Lab API
job worker). Cost is computed at record time from
LLM_COST_RATES_JSON (env map of USD per 1M tokens); unpriced models
record null cost and rollups surface unpriced counts instead of
treating unknown as free. getCostForReport/getCostForJob +
getUsageTotalsSince (wired into the admin overview 30-day totals)
close the T5.8 row. Recording is fail-soft (try/catch + warn) so
accounting can never break or block the clinical path; erasure
purges by userId and retention cascades by reportId (pinned in
data-rights integration). Unit suite (extract/parse/compute) +
integration suite (record/rollup/erasure) green; FLJS unchanged.

### F-SU-51 stitch OCR eval + ADR-0023 dispositions (2026-12-26)

Stitch-width OCR eval shipped and run on GitHub runners
(ocr-screening.yml stitch-screen job, run 51911067594; RapidOCR,
6 fixture pairs, 45 expected values): singles native 44/45 (97.8%),
stitched @1200px 45/45, @1600px 45/45, @2400px 45/45. The current
client target (1600px, never upscale, 24px gap, JPEG 92) loses
nothing measurable vs 2400px at this sample size and uploads less —
no change. F-SU-51 closed; script + job remain for re-runs.

ADR-0023 dispositions verified against code (no fabricated builds):

- Confidence (item 2): trigger unmet - production Mistral OCR
  returns markdown/text with no per-value scores to propagate.
  Tiers (text/ocr/corrected) + span capture are the shipped
  provenance surface; trends now shows the same tier caption as
  reports (parity fix; trends visual UNVERIFIED behind the Pro
  paywall for the free test account, identical markup typechecked).
- Resumable onboarding (item 7): goal picker already persists
  server-side and the first-run card is data-derived, so the flow
  resumes across refresh/device today (integration-tested); no
  owned multi-step signup exists for the remaining trigger.
- Perspective/crop (item 5) and background notify (item 6) remain
  behind their recorded triggers (launch-blocking skew, HA-009 +
  async migration respectively).

### Manual photo crop shipped (ADR-0023 item 5 slice, 2026-12-26)

Single-photo uploads now preview with a drag-to-crop overlay
(src/lib/image-crop.ts pure geometry: drag normalization, clamp with
minimum edge, display<->source mapping — 6 unit tests). Fractions
(0..1) are orientation-proof: EXIF-oriented preview and the oriented
bitmap share the same frame, so mapping cannot skew. Crop exports
via canvas to the existing prepare path (downscale cap still applies);
multi-photo stitch and PDFs untouched. Upload FLJS 134 -> 135 kB
(+1 kB crop UI). Verified signed-in in browser: preview renders,
drag draws the box (dimmed surround screenshot), reset clears,
re-drag applies, upload proceeds through the cropped file. Auto
perspective warp remains deferred per ADR-0023 (trigger unmet).
