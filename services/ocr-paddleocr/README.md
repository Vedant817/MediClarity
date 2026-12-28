# `services/ocr-paddleocr`

Apache-2.0 sibling OCR microservice matching `services/ocr-docling/app.py` and the
TypeScript `PaddleOcrProvider` contract (`src/server/ocr/http-providers.ts`, ADR-0036, ADR-0043).

- `GET /health` → `{ "status": "ok", "provider": "paddleocr", "paddleocrAvailable": <bool> }`
- `POST /v1/ocr` → `{ "bytes_base64": "...", "mime": "application/pdf" }`
  returns pages with bounding boxes (`[x0, y0, x1, y1]`), text, and optional per-block confidence.

**Safety invariants:** 20 MB upload cap (`413`), base64 validation (`422`), tempfile deleted in
`finally`, lazy `paddleocr` import (`503` when absent), static error messages, `--no-access-log`,
non-root container user (`ocruser`).

**Pin note:** Per [BENCHMARKS.md](../../docs/performance/BENCHMARKS.md), `PaddleOCR 2.10.0` +
`paddlepaddle 2.6.2` scored `79/90` on cloud screening (`3.x` crashed on PIR/oneDNN).
Uncomment those pins when building the production GPU/CPU container (`HA-016`).
