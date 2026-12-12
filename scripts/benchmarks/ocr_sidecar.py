"""RapidOCR sidecar for the MediClarity-IN scorer (Goal 3/7 suite 2).

Usage:
  python ocr_sidecar.py <image1> [image2 ...]

Prints one JSON object per line: {"file":..., "text":..., "ms":...}
Uses the isolated ML venv (scripts/benchmarks/requirements-ml.txt).
"""

import json
import sys
import time
from pathlib import Path


def main():
    from rapidocr_onnxruntime import RapidOCR

    engine = RapidOCR()
    for raw in sys.argv[1:]:
        path = Path(raw)
        started = time.perf_counter()
        result, _elapse = engine(str(path))
        ms = round((time.perf_counter() - started) * 1000)
        text = "\n".join(item[1] for item in (result or []))
        # ensure_ascii: OCR text can contain glyphs (e.g. >=) that crash
        # cp1252 stdout on Windows; JSON \uXXXX escapes parse identically.
        print(json.dumps({"file": str(path), "text": text, "ms": ms}, ensure_ascii=True), flush=True)


if __name__ == "__main__":
    main()
