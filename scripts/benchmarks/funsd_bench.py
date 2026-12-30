"""FUNSD public-benchmark OCR scoring (Goal 3/7 suite 2).

Reads the downloaded nielsr/funsd parquet (image bytes + token annotations),
runs RapidOCR / docTR (if importable) / Ollama VLM transcription on the
first N test-split images, and scores CER from the token stream joined in
reading order. Screening-grade public comparator alongside MediClarity-IN;
the lab-report suite remains the adoption gate.

  %TEMP%\\opencode\\ml-venv\\Scripts\\python scripts/benchmarks/funsd_bench.py
"""

import base64
import io
import json
import time
import urllib.request
from pathlib import Path

CACHE = Path.home() / ".cache" / "mediclarity-ml-bench" / "funsd"
LIMIT = 15


def lev(a, b):
    if len(a) < len(b):
        a, b = b, a
    prev = list(range(len(b) + 1))
    for i, ca in enumerate(a, 1):
        cur = [i]
        for j, cb in enumerate(b, 1):
            cur.append(min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (ca != cb)))
        prev = cur
    return prev[-1]


def load_rows():
    import pyarrow.parquet as pq

    table = pq.read_table(CACHE / "data" / "test-00000-of-00001.parquet")
    cols = table.column_names
    rows = table.to_pylist()
    return cols, rows[:LIMIT]


def gt_text(row):
    # nielsr/funsd schema: words (list[str]) aligned with bbox/ner_tags.
    words = row.get("words") or row.get("tokens") or []
    return " ".join(words)


def save_image(row, idx):
    img = row.get("image")
    data = None
    if isinstance(img, dict) and "bytes" in img:
        data = img["bytes"]
    elif isinstance(img, (bytes, bytearray)):
        data = bytes(img)
    if not data:
        return None
    dest = CACHE / f"funsd-{idx}.png"
    dest.write_bytes(data)
    return dest


def run_rapidocr(paths):
    from rapidocr_onnxruntime import RapidOCR

    engine = RapidOCR()
    out = {}
    for p in paths:
        result, _ = engine(str(p))
        out[str(p)] = "\n".join(item[1] for item in (result or []))
    return out


def run_vlm(paths):
    out = {}
    prompt = "Transcribe ALL text in this document image exactly as printed, in reading order. Output only the transcription."
    for p in paths:
        body = json.dumps(
            {
                "model": "qwen2.5vl:7b",
                "prompt": prompt,
                "images": [base64.b64encode(Path(p).read_bytes()).decode()],
                "stream": False,
            }
        ).encode()
        req = urllib.request.Request(
            "http://127.0.0.1:11434/api/generate",
            data=body,
            headers={"Content-Type": "application/json"},
        )
        with urllib.request.urlopen(req, timeout=600) as resp:
            out[str(p)] = json.loads(resp.read()).get("response", "")
    return out


def main():
    cols, rows = load_rows()
    paths = []
    gts = []
    for i, row in enumerate(rows):
        p = save_image(row, i)
        if p:
            paths.append(p)
            gts.append(gt_text(row))
    engines = {}
    started = time.perf_counter()
    engines["rapidocr"] = (run_rapidocr(paths), round((time.perf_counter() - started) * 1000))
    started = time.perf_counter()
    try:
        engines["ollama-vlm"] = (run_vlm(paths), round((time.perf_counter() - started) * 1000))
    except Exception as err:  # noqa: BLE001
        engines["ollama-vlm"] = ({}, str(err)[:200])
    summary = {"columns": cols, "images": len(paths), "engines": {}}
    for name, (texts, ms) in engines.items():
        if not texts:
            summary["engines"][name] = {"error": str(ms)[:200]}
            continue
        total_chars = total_dist = 0
        for p, gt in zip(paths, gts):
            hyp = texts.get(str(p), "")
            # Collapse whitespace on BOTH sides: line-break placement is an
            # engine rendering choice, not a character error.
            norm = lambda t: " ".join(t.lower().split())
            total_dist += lev(norm(gt), norm(hyp))
            total_chars += max(len(norm(gt)), 1)
        summary["engines"][name] = {"total_ms": ms, "cer": round(total_dist / total_chars, 4) if total_chars else None}
    print(json.dumps(summary, indent=2))


if __name__ == "__main__":
    main()
