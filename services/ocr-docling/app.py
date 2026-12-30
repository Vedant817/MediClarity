"""Docling OCR microservice scaffold (T3.10, ADR-0036).

Contract (mirrors the TypeScript ``DoclingOcrProvider`` in
``src/server/ocr/http-providers.ts``):

- ``GET /health`` -> ``{"status": "ok", "provider": "docling",
  "doclingAvailable": <bool>}``
- ``POST /v1/ocr`` with JSON ``{"bytes_base64": "...", "mime": "application/pdf"}``
  -> ``{"provider": "docling", "model": "docling", "pages": [{"pageNumber": 1,
  "markdown": "...", "text": "...", "tables": []}]}``

Safety invariants:
- ``docling`` is imported lazily, inside the request handler, so this module
  (schema, ``/health``) loads cleanly when the package is not installed; in
  that case ``/v1/ocr`` returns a clear 503 and ``/health`` reports
  ``doclingAvailable: false``.
- Uploads are capped at 20 MB (413 beyond that) and must be non-empty valid
  base64.
- Document bytes are written to a tempfile only because Docling converts from
  a path; the tempfile is deleted in a ``finally`` block immediately after the
  conversion. Nothing is persisted.
- Zero PHI logging: no request/response logging anywhere in this module, and
  the recommended uvicorn invocation uses ``--no-access-log`` (see Dockerfile).
"""

from __future__ import annotations

import base64
import binascii
import importlib.util
import os
import tempfile
from pathlib import Path

from fastapi import FastAPI, HTTPException
from pydantic import BaseModel, Field

MAX_UPLOAD_BYTES = 20 * 1024 * 1024
PROVIDER_ID = "docling"
MODEL_ID = "docling"

_SUFFIX_BY_MIME = {
    "application/pdf": ".pdf",
    "image/png": ".png",
    "image/jpeg": ".jpg",
    "image/webp": ".webp",
    "image/tiff": ".tif",
    "image/bmp": ".bmp",
    "image/gif": ".gif",
}


class OcrRequest(BaseModel):
    bytes_base64: str = Field(min_length=1)
    mime: str = Field(min_length=1, max_length=128)


class OcrPageOut(BaseModel):
    pageNumber: int
    markdown: str
    text: str
    tables: list[str] = []


class OcrResponse(BaseModel):
    provider: str
    model: str
    pages: list[OcrPageOut]


def _docling_available() -> bool:
    return importlib.util.find_spec("docling") is not None


app = FastAPI(title="mediclarity-ocr-docling", docs_url=None, redoc_url=None)


@app.get("/health")
def health() -> dict[str, object]:
    return {
        "status": "ok",
        "provider": PROVIDER_ID,
        "doclingAvailable": _docling_available(),
    }


@app.post("/v1/ocr", response_model=OcrResponse)
def ocr(request: OcrRequest) -> OcrResponse:
    if not _docling_available():
        raise HTTPException(
            status_code=503,
            detail="docling package is not installed on this service",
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
    try:
        # Lazy import: keeps module import + /health clean without docling.
        from docling.document_converter import DocumentConverter

        with tempfile.NamedTemporaryFile(suffix=suffix, delete=False) as tmp:
            tmp.write(data)
            tmp_path = Path(tmp.name)

        result = DocumentConverter().convert(str(tmp_path))
        markdown = result.document.export_to_markdown()
    except HTTPException:
        raise
    except Exception:
        # Static message only: conversion errors can embed file paths/content.
        raise HTTPException(status_code=502, detail="docling conversion failed") from None
    finally:
        if tmp_path is not None:
            tmp_path.unlink(missing_ok=True)

    return OcrResponse(
        provider=PROVIDER_ID,
        model=MODEL_ID,
        pages=[OcrPageOut(pageNumber=1, markdown=markdown, text=markdown, tables=[])],
    )


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(
        app,
        host=os.environ.get("OCR_DOCLING_HOST", "0.0.0.0"),
        port=int(os.environ.get("OCR_DOCLING_PORT", "8001")),
        access_log=False,
    )
