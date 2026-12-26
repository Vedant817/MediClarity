# MediClarity Docling OCR microservice

Self-hosted FastAPI scaffold for the open OCR track (T3.10, ADR-0036). It
exposes the contract the TypeScript `DoclingOcrProvider`
(`src/server/ocr/http-providers.ts`) calls:

- `GET /health` → `{"status":"ok","provider":"docling","doclingAvailable":<bool>}`
- `POST /v1/ocr` with JSON `{"bytes_base64":"...","mime":"application/pdf"}`
  → `{"provider":"docling","model":"docling","pages":[{"pageNumber":1,"markdown":"...","text":"...","tables":[]}]}`

Safety properties:

- `docling` is imported lazily per request, so the schema and `/health` load
  cleanly without the package installed; `/v1/ocr` then returns a clear `503`.
- Uploads are capped at 20 MB (`413` beyond), must be non-empty valid base64.
- Document bytes go to a tempfile only because Docling converts from a path;
  it is deleted in a `finally` immediately after conversion. Nothing persists.
- Zero PHI logging: no request/response logging in `app.py`, and the
  server is started with `--no-access-log`.

## Run locally

```bash
python -m venv .venv
.venv\Scripts\activate        # Windows; use .venv/bin/activate on POSIX
pip install -r requirements.txt
# For real OCR, pin + install Docling first (see requirements.txt note):
# pip install "docling==<verified-version>"
uvicorn app:app --host 127.0.0.1 --port 8001 --no-access-log
```

Health check:

```bash
curl http://127.0.0.1:8001/health
```

OCR a file (base64-encode locally; do not put document bytes in shell history
you share in production):

```bash
python -c "import base64,json,sys; print(json.dumps({'bytes_base64': base64.b64encode(open(sys.argv[1],'rb').read()).decode(), 'mime':'application/pdf'}))" ./sample.pdf > /tmp/ocr-request.json
curl -s -X POST http://127.0.0.1:8001/v1/ocr -H 'Content-Type: application/json' --data @/tmp/ocr-request.json
```

## Docker

```bash
docker build -t mediclarity-ocr-docling .
docker run --rm -p 8001:8001 mediclarity-ocr-docling
```

The image runs as a non-root user and healthchecks `/health`. Pin the base
image by digest and the Docling version (see `requirements.txt`) before any
production build. No secrets are baked in.

## Licenses

- **Docling — MIT** (IBM `docling-project/docling`). Verify the current
  release and the licenses of any model weights it downloads at runtime
  before pinning (see `requirements.txt`).
- **PaddleOCR — Apache-2.0** (the sibling self-hosted option behind the same
  `OcrProvider` interface; not part of this service).
- **VLM providers — check the served model's license individually.** The
  interface only guarantees an OpenAI-compatible endpoint; model licenses
  vary widely and are the deployer's responsibility.
