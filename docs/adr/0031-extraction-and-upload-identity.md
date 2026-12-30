# 0031. Identify prepared uploads and version extraction settings

Accepted locally, 2026-12-26.

## Context

Changing a crop can leave the original photo unchanged. The old session key could select chunks from an earlier crop. Historical extractions also lack the settings needed to interpret eval drift.

## Decision

Hash the final upload bytes locally. Use direct multipart when private storage or hashing is unavailable. Retry only idempotent chunk writes once. Give drag and drop and keyboard selection the same checks. Save a structured extraction configuration snapshot with new ingested reports and rows. Hash only static prompt templates. Hash ordered normalization predictions separately from eval timestamps.

## Trace correlation

The trace label `extract-v1` identifies `src/lib/prompts/extract.v1.ts`. Its template digest for this revision is `a5ad6d9c4882d120cb64a8ad494d78fc62f8aa058fc36ebea3fba7ef7088ff6b`. Recompute it with `node --experimental-strip-types -e "import('./src/lib/prompts/extract.v1.ts').then(m=>console.log(m.extractionPromptVersion))"`. Version the trace label alongside future template changes.

## Alternatives and trade-offs

Original-file metadata leaks names and misses edits. Prepared bytes require one bounded read and re-encoding can miss a resume. A report-only snapshot saves space but requires a join for row audits. Duplicate small snapshots avoid that join.

## Drawbacks and reversibility

Model aliases can drift and an unset seed gives no reproducibility guarantee. Leave legacy records absent. Reverting the clients and optional fields requires no migration. Old staged sessions expire under the existing TTL.
