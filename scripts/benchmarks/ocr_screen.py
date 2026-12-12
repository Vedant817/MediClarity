"""Cloud screening for OCR engines that cannot run on the maintainer PC
(ADR-0021: no local model execution on the dev box). Runs on GitHub
Actions runners via .github/workflows/ocr-screening.yml.

Usage: python ocr_screen.py <paddle|docling> [limit]
Scores strict rows (printed name AND bounded value AND unit present) on
the first N files of the standard MediClarity-IN comparison subset
(every 10th image-bearing report; same subset as ocr_compare.py).
Baseline on the first 6 files (RapidOCR, dev PC, 2026-12-12): 24/28
strict rows in 24.9 s total. Prints one JSON object; errors are
reported in-band so the artifact always uploads.
"""

import json
import re
import sys
import time
import traceback
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
GT = json.loads((ROOT / "eval/heldout/ground-truth.json").read_text(encoding="utf-8"))
MANIFEST = json.loads((ROOT / "eval/heldout/manifest.json").read_text(encoding="utf-8"))
META = {f["file"]: f for f in MANIFEST["files"]}


def subset_files(limit):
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
        if len(out) >= limit:
            break
    return out[:limit]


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


def run_paddle(files):
    # paddlepaddle 3.3.1 PIR executor raises NotImplementedError in the
    # oneDNN instruction path on GH runners (ConvertPirAttribute2RuntimeAttribute,
    # runs 48946075386/49024322042 - FLAGS_use_onednn=0 did NOT avoid it;
    # the measured pairing is the pinned 2.10.0/2.6.2 in the workflow).
    import os

    os.environ.setdefault("FLAGS_use_onednn", "0")
    from paddleocr import PaddleOCR

    try:
        ocr = PaddleOCR(
            lang="en",
            use_doc_orientation_classify=False,
            use_doc_unwarping=False,
            use_textline_orientation=False,
        )
    except TypeError:
        ocr = PaddleOCR(lang="en", use_gpu=False, show_log=False)
    out = {}
    for rel, _meta, _rows in files:
        texts = []
        if hasattr(ocr, "predict"):
            for res in ocr.predict(str(ROOT / rel)):
                texts = list(getattr(res, "rec_texts", []) or [])
        else:
            result = ocr.ocr(str(ROOT / rel), cls=False)
            if result and result[0]:
                texts = [line[1][0] for line in result[0]]
        out[rel] = "\n".join(texts)
    return out


def run_docling(files):
    from docling.document_converter import DocumentConverter

    converter = DocumentConverter()
    out = {}
    for rel, _meta, _rows in files:
        result = converter.convert(str(ROOT / rel))
        out[rel] = result.document.export_to_text()
    return out


def main():
    engine = sys.argv[1] if len(sys.argv) > 1 else "paddle"
    limit = int(sys.argv[2]) if len(sys.argv) > 2 else 6
    files = subset_files(limit)
    started = time.perf_counter()
    summary = {"engine": engine, "subset_files": len(files), "runner": "github-actions"}
    try:
        runner = run_paddle if engine == "paddle" else run_docling
        texts = runner(files)
        total_ms = round((time.perf_counter() - started) * 1000)
        by_type = {}
        tot_pass = tot_rows = 0
        seen = set()
        for rel, meta, rows in files:
            key = rel.rsplit("-p", 1)[0] if meta["inputType"] == "multipage" else rel
            if key in seen:
                continue
            seen.add(key)
            combined = texts.get(rel, "")
            if meta["inputType"] == "multipage":
                combined += "\n" + texts.get(rel.replace("-p1.png", "-p2.png"), "")
            passed = strict_rows(combined, rows)
            tot_pass += passed
            tot_rows += len(rows)
            slot = by_type.setdefault(meta["inputType"], [0, 0])
            slot[0] += passed
            slot[1] += len(rows)
        summary.update(
            {
                "total_ms": total_ms,
                "strict_rows": f"{tot_pass}/{tot_rows}",
                "by_type": {t: f"{v[0]}/{v[1]}" for t, v in sorted(by_type.items())},
            }
        )
    except Exception:  # noqa: BLE001 - screening must report in-band
        summary["error"] = traceback.format_exc()[-1500:]
        summary["total_ms"] = round((time.perf_counter() - started) * 1000)
    print(json.dumps(summary, indent=2))


if __name__ == "__main__":
    main()
