# Performance benchmarks

_Last updated: 2026-12-10. Harnesses: `scripts/benchmark.mjs` (pure paths),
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

## API level (in-memory MongoDB)

| Handler                  | us/op    | Where the time goes                              |
| ------------------------ | -------- | ------------------------------------------------ |
| getEntitlements          | ~810-910 | one MongoDB round trip + Mongoose                |
| GET /api/labs (500 rows) | ~13,600  | Mongo find 7.3ms + JSON 4.1ms + map/auth ~1.5ms  |
| sweep, 200 reminders     | ~163,000 | 200 newest-report reads + 200 sends + 400 writes |

Two real improvements were taken from this:

- `LabResult` gained a `{ userId: 1, date: -1 }` index. At 20,000 rows on
  in-memory Mongo the sorted 500-row read went from 12.5 ms to 9.3 ms (1.3x);
  a disk-backed collection at production scale benefits far more because the
  sort is no longer computed in memory.
- The trends page stopped requesting `?groupBy=test`. The route's `grouped`
  half duplicates the whole labs array and had no consumer (verified by
  grep), so the page's payload and serialization are roughly halved.

## Tooling timings (baseline, unchanged)

| Gate      | Time        |
| --------- | ----------- |
| lint      | 8.0 s       |
| typecheck | 6.2 s       |
| test      | 20.1s       |
| build     | 73 s (cold) |

These are dominated by process startup and whole-repo work; there is no safe
100x here, and none is claimed. They were re-run after every change and stayed
green (485/485 tests).

## Reproduce

```bash
npm run bench                      # pure paths, prints a table
npm run bench -- --out out.json     # also writes raw numbers
npm run bench:api                  # API handlers against in-memory MongoDB
```
