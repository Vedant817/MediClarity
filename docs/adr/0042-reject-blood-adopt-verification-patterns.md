# ADR-0042: Reject `anomalyco/blood` Runtime Adoption; Adopt Verification & Test-Speed Patterns

- **Status:** Accepted
- **Date:** 2026-12-26
- **Refs:** User research request on `https://github.com/anomalyco/blood`, `docs/adr/0039-monorepo-deferral.md`, `docs/ops/SLO.md`, `docs/performance/BENCHMARKS.md`

## Context

We evaluated `anomalyco/blood` (MIT-licensed, C-bootstrapped systems programming language compiling to native code and WebAssembly) to see whether any component could make MediClarity faster.

Key facts observed from the repository's README on 2026-12-26:

- Explicitly marked **early pre-alpha**, with no backward compatibility before `1.0`.
- Ownership checker has **known gaps**.
- Cryptography and TLS packages are **unaudited** ("Do not use them in production").
- Windows support is **experimental** (our development environment is Windows).

Meanwhile, MediClarity's measured CPU paths are already single-digit milliseconds (`buildSeries` 2,000 rows ≈ 4–6 ms, `GET /api/labs` 500 rows ≈ 13.8 ms, `getEntitlements` ≈ 1.16 ms, 10 KB AES-256-GCM envelope round-trip median 0.177 ms). Actual latency is dominated by OCR/LLM inference, remote object storage/network RTT (Cloudinary 1,067 ms vs local S3 9 ms, `HA-012`), and MongoDB/client RTT.

## Decision

1. **Do not adopt Blood** in MediClarity's runtime, crypto/TLS, database drivers, HTTP server, or build toolchain. Revisit post-1.0 only if profiling ever reveals a pure, non-crypto, non-PHI CPU bottleneck better served by a tiny WASM utility than existing `pdf.js`/`sharp`/Node libraries.
2. **Adopt three zero-dependency ideas/patterns immediately in TypeScript:**
   - **Deterministic property-based testing with shrinking** (`tests/property-safety.test.mjs`, inspired by Blood's `std.Tape`): reproducible seeded fuzzing of `groundExtractedLabsToOcr`, `importFhirBundle`, `parsePrintedRange`, `parseHl7OruR01`, and `translation-mask`.
   - **Incremental local test runner** (`scripts/agent/test-changed.mjs` + `npm run test:changed`, inspired by Blood's incremental test skipping): runs only tests impacted by local `git` changes during inner-loop development while keeping full `npm test` in Husky hooks and CI.
   - **Continue capability/DI seams** (inspired by Blood's `needs`/`provide`) in new adapters and tests.
3. **Fix two concrete real-world speed wins discovered during the audit:**
   - Add the born-digital `extractPdfTextLayer` shortcut + overlapped `extract`/`summary` `Promise.all` to `src/lib/lab-structure.ts` (Lab API sync & async jobs).
   - Replace in-memory 30-day `LlmUsageRecord.find` scanning in `getUsageTotalsSince` (`src/lib/llm-usage.ts`) with MongoDB `$group` aggregation.

## Consequences

- Zero new compiler/runtime dependencies or pre-alpha security risk on PHI paths.
- Faster local inner-loop test feedback and stronger fuzzing coverage of clinical safety invariants.
- Measurable Lab API speedup on born-digital PDFs and constant-memory admin usage rollups.
