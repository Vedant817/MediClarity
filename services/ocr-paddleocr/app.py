"""PaddleOCR / PP-StructureV3 microservice scaffold (T3.10, ADR-0036, ADR-0043).

Contract (mirrors the TypeScript ``PaddleOcrProvider`` in
``src/server/ocr/http-providers.ts`` and sibling ``services/ocr-docling/app.py``):

- ``GET /health`` -> ``{"status": "ok", "provider": "paddleocr",
  "paddleocrAvailable": <bool>}``
- ``POST /v1/ocr`` with JSON ``{"bytes_base64": "...", "mime": "application/pdf"}``
  -> ``{"provider": "paddleocr", "model": "paddleocr-2.10", "pages": [{"pageNumber": 1,
  "markdown": "...", "text": "...", "blocks": [{"bbox": [x0, y0, x1, y1],
  "text": "...", "confidence": 0.99}], "tables": []}]}``

Safety invariants:
- ``paddleocr`` is imported lazily inside the request handler so ``/health`` and
  unit checks load cleanly without heavyweight ML wheels; ``/v1/ocr`` returns
  HTTP 503 when ``paddleocr`` is not installed.
- Uploads are capped at 20 MB (413 beyond that) and must be valid non-empty base64.
- Bytes are written to a temporary file only during inference and deleted in
  ``finally``. Nothing is persisted.
- Zero PHI logging: no request/response logging; run uvicorn with ``--no-access-log``.
- Note (BENCHMARKS.md): pin PaddleOCR 2.10.0 + paddlepaddle 2.6.2 (3.x crashed on
  CI PIR/oneDNN executor).
"""

from __future__ import annotations

import base64
import binascii
import importlib.util
import tempfile
from pathlib import Path

from fastapi import FastAPI, HTTPException
from pydantic import BaseModel, Field

MAX_UPLOAD_BYTES = 20 * 1024 * 1024
PROVIDER_ID = "paddleocr"
MODEL_ID = "paddleocr-2.10"

_SUFFIX_BY_MIME = {
    "application/pdf": ".pdf",
    "image/png": ".png",
    "image/jpeg": ".jpg",
    "image/webp": ".webp",
    "image/tiff": ".tif",
    "image/bmp": ".bmp",
}


class OcrRequest(BaseModel):
    bytes_base64: str = Field(min_length=1)
    mime: str = Field(min_length=1, max_length=128)


class OcrBlockOut(BaseModel):
    bbox: list[float]
    text: str
    confidence: float | None = None


class OcrPageOut(BaseModel):
    pageNumber: int
    markdown: str
    text: str
    blocks: list[OcrBlockOut] = []
    tables: list[str] = []


class OcrResponse(BaseModel):
    provider: str
    model: str
    pages: list[OcrPageOut]


def _paddleocr_available() -> bool:
    return importlib.util.find_spec("paddleocr") is not None


def _quad_to_bbox(quad: object) -> list[float]:
    if not isinstance(quad, (list, tuple)) or len(quad) < 4:
        return [0.0, 0.0, 0.0, 0.0]
    xs: list[float] = []
    ys: list[float] = []
    for pt in quad:
        if isinstance(pt, (list, tuple)) and len(pt) >= 2:
            xs.append(float(pt[0]))
            ys.append(float(pt[1]))
    if not xs or not ys:
        return [0.0, 0.0, 0.0, 0.0]
    return [min(xs), min(ys), max(xs), max(ys)]


app = FastAPI(title="mediclarity-ocr-paddleocr", docs_url=None, redoc_url=None)


@app.get("/health")
def health() -> dict[str, object]:
    return {
        "status": "ok",
        "provider": PROVIDER_ID,
        "paddleocrAvailable": _paddleocr_available(),
    }


@app.post("/v1/ocr", response_model=OcrResponse)
def ocr(request: OcrRequest) -> OcrResponse:
    if not _paddleocr_available():
        raise HTTPException(
            status_code=503,
            detail="paddleocr package is not installed on this service",
        )

    try:
        data = base64.b64decode(request.bytes_base64, validate=True)
    except (binascii.Error, ValueError):
        raise HTTPException(status_code=422, detail="bytes_base64 is not valid base64") from None

    if len(data) == 0:
        raise HTTPException(status_code=422, detail="document bytes must be non-empty")
    if len(data) > MAX_UPLOAD_BYTES:
        raise HTTPException(status_code=413, detail="document exceeds the 20 MB upload cap")

    suffix = _SUFFIX_BY_MIME.get(request.mime.strip().lower(), ".bin")
    tmp_path: Path | None = None
    pages: list[OcrPageOut] = []
    try:
        # Lazy import: keeps module import + /health clean without paddleocr.
        from paddleocr import PaddleOCR

        with tempfile.NamedTemporaryFile(suffix=suffix, delete=False) as tmp:
            tmp.write(data)
            tmp_path = Path(tmp.name)

        engine = PaddleOCR(use_angle_cls=True, lang="en", show_log=False)
        raw_pages = engine.ocr(str(tmp_path), cls=True) or []
        for idx, page_items in enumerate(raw_pages, start=1):
            blocks: list[OcrBlockOut] = []
            lines: list[str] = []
            for item in page_items or []:
                if not isinstance(item, (list, tuple)) or len(item) < 2:
                    continue
                quad, rec = item[0], item[1]
                if not isinstance(rec, (list, tuple)) or len(rec) < 1:
                    continue
                text = str(rec[0])
                conf = float(rec[1]) if len(rec) >= 2 and rec[1] is not None else None
                blocks.append(OcrBlockOut(bbox=_quad_to_bbox(quad), text=text, confidence=conf))
                lines.append(text)
            joined = "\n".join(lines)
            pages.append(
                OcrPageOut(
                    pageNumber=idx,
                    markdown=joined,
                    text=joined,
                    blocks=blocks,
                    tables=[],
                )
            )
    except HTTPException:
        raise
    except Exception:
        # Static message only: OCR errors must never echo document bytes or paths.
        raise HTTPException(status_code=500, detail="paddleocr conversion failed") from None
    finally:
        if tmp_path is not None:
            tmp_path.unlink(missing_ok=True)

    return OcrResponse(provider=PROVIDER_ID, model=MODEL_ID, pages=pages)
