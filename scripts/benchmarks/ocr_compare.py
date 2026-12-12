"""OCR engine comparison on a MediClarity-IN subset (Goal 3/7 suite 2).

Engines: RapidOCR (PP-OCR ONNX), docTR (if importable), Ollama VLM
(qwen2.5vl:7b transcribe prompt). Scores strict rows (printed name AND
bounded value AND unit all present in OCR text) per input type on every
10th image-bearing report. Tesseract binary is not present on this
machine (tesseract.js numbers live in bench:ocr on a different page -
cited, not re-run here). PaddleOCR does not build on Python 3.14 here
(meson/GCC failure recorded in FEATURES.md).

  %TEMP%\\opencode\\ml-venv\\Scripts\\python scripts/benchmarks/ocr_compare.py
"""

import base64
import json
import re
import time
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
GT = json.loads((ROOT / "eval/heldout/ground-truth.json").read_text(encoding="utf-8"))
MANIFEST = json.loads((ROOT / "eval/heldout/manifest.json").read_text(encoding="utf-8"))
META = {f["file"]: f for f in MANIFEST["files"]}


def subset_files():
    out = []
    for i, (rel, rows) in enumerate(GT["reports"].items()):
        meta = META[rel]
        if meta["inputType"] == "born_digital" or i % 10 != 0:
            continue
        if meta["inputType"] == "multipage":
            out.append((rel.replace(".pdf", "-p1.png"), meta, rows))
            out.append((rel.replace(".pdf", "-p2.png"), meta, rows))
        elif meta["inputType"] == "scanned":
            out.append((rel.replace(".pdf", ".png"), meta, rows))
        else:
            out.append((rel, meta, rows))
    return out


def strict_rows(text, rows):
    low = text.lower()
    passed = 0
    for row in rows:
        if row["test"].lower() not in low:
            continue
        if not re.search(rf"(?<![\d.]){re.escape(str(row['value']).lower())}(?![\d.])", low):
            continue
        unit = str(row.get("unit") or "").lower()
        if unit and unit not in low:
            continue
        passed += 1
    return passed


def run_rapidocr(files):
    from rapidocr_onnxruntime import RapidOCR

    engine = RapidOCR()
    out = {}
    for rel, _meta, _rows in files:
        result, _ = engine(str(ROOT / rel))
        out[rel] = "\n".join(item[1] for item in (result or []))
    return out


def run_doctr(files):
    try:
        from doctr.io import DocumentFile
        from doctr.models import ocr_predictor
    except Exception as err:  # noqa: BLE001
        return {}, f"unavailable: {type(err).__name__}: {err}"[:200]
    predictor = ocr_predictor(pretrained=True)
    out = {}
    for rel, _meta, _rows in files:
        doc = DocumentFile.from_images(str(ROOT / rel))
        result = predictor(doc)
        pages = []
        for page in result.pages:
            for block in page.blocks:
                for line in block.lines:
                    pages.append(" ".join(w.value for w in line.words))
        out[rel] = "\n".join(pages)
    return out, None


def run_surya(files):
    # Surya 0.24 API: RecognitionPredictor() full-page mode returns
    # PageOCRResult blocks with html; text = cleaned block html in
    # reading order (the earlier FoundationPredictor API no longer exists).
    from PIL import Image
    from surya.recognition import RecognitionPredictor, clean_block_html

    recognizer = RecognitionPredictor()
    out = {}
    for rel, _meta, _rows in files:
        image = Image.open(ROOT / rel)
        pages = recognizer([image])
        blocks = sorted(pages[0].blocks, key=lambda b: b.reading_order) if pages else []
        out[rel] = "\n".join(clean_block_html(b.html) for b in blocks if b.html)
    return out


def run_vlm(files):
    out = {}
    prompt = (
        "Transcribe ALL text in this laboratory report image exactly as printed, "
        "line by line. Include every test name, value, unit, reference range and flag. "
        "Output only the transcription."
    )
    for rel, _meta, _rows in files:
        data = base64.b64encode((ROOT / rel).read_bytes()).decode()
        body = json.dumps(
            {"model": "qwen2.5vl:7b", "prompt": prompt, "images": [data], "stream": False}
        ).encode()
        req = urllib.request.Request(
            "http://127.0.0.1:11434/api/generate",
            data=body,
            headers={"Content-Type": "application/json"},
        )
        with urllib.request.urlopen(req, timeout=600) as resp:
            out[rel] = json.loads(resp.read()).get("response", "")
    return out


def main():
    import sys

    only = set(sys.argv[1].split(",")) if len(sys.argv) > 1 else None
    files = subset_files()
    if len(sys.argv) > 2:
        files = files[: int(sys.argv[2])]  # screening limit (first N subset files)
    engines = {}
    rapid_ms = doctr_ms = vlm_ms = surya_ms = None
    doctr_err = None
    vlm_err = None
    surya_err = None
    doctr_texts = {}
    if only is None or "rapidocr" in only:
        started = time.perf_counter()
        engines["rapidocr"] = run_rapidocr(files)
        rapid_ms = round((time.perf_counter() - started) * 1000)
    if only is None or "doctr" in only:
        started = time.perf_counter()
        doctr_texts, doctr_err = run_doctr(files)
        doctr_ms = round((time.perf_counter() - started) * 1000)
        if doctr_texts:
            engines["doctr"] = doctr_texts
    if only is None or "surya" in only:
        started = time.perf_counter()
        try:
            engines["surya"] = run_surya(files)
            surya_ms = round((time.perf_counter() - started) * 1000)
            surya_err = None
        except Exception as err:  # noqa: BLE001
            surya_ms = None
            surya_err = f"{type(err).__name__}: {err}"[:200]
    if only is None or "vlm" in only:
        started = time.perf_counter()
        try:
            engines["ollama-vlm-qwen2.5vl:7b"] = run_vlm(files)
            vlm_ms = round((time.perf_counter() - started) * 1000)
        except Exception as err:  # noqa: BLE001
            vlm_err = f"{type(err).__name__}: {err}"[:200]

    summary = {"subset_reports": len(files), "engines": {}}
    totals = {"rapidocr": rapid_ms, "doctr": doctr_ms if doctr_texts else None, "surya": surya_ms, "ollama-vlm-qwen2.5vl:7b": vlm_ms}
    for name, texts in engines.items():
        by_type = {}
        tot_pass = tot_rows = 0
        seen_reports = set()
        for rel, meta, rows in files:
            report_key = rel.rsplit("-p", 1)[0] if meta["inputType"] == "multipage" else rel
            if report_key in seen_reports:
                continue
            seen_reports.add(report_key)
            combined = texts.get(rel, "")
            if meta["inputType"] == "multipage":
                combined += "\n" + texts.get(rel.replace("-p1.png", "-p2.png"), "")
            passed = strict_rows(combined, rows)
            tot_pass += passed
            tot_rows += len(rows)
            slot = by_type.setdefault(meta["inputType"], {"passed": 0, "rows": 0})
            slot["passed"] += passed
            slot["rows"] += len(rows)
        summary["engines"][name] = {
            "total_ms": totals.get(name),
            "strict_rows": f"{tot_pass}/{tot_rows}",
            "by_type": {t: f"{v['passed']}/{v['rows']}" for t, v in sorted(by_type.items())},
        }
    if surya_err:
        summary["engines"]["surya"] = {"error": surya_err}
    if doctr_err:
        summary["engines"]["doctr"] = {"error": doctr_err}
    if vlm_err:
        summary["engines"]["ollama-vlm-qwen2.5vl:7b"] = {"error": vlm_err}
    print(json.dumps(summary, indent=2))


if __name__ == "__main__":
    main()
