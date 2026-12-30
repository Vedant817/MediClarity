"""SROIE public-benchmark OCR scoring (Goal 3/7 suite 2).

Reads the downloaded HF `sroie` dataset from
~/.cache/mediclarity-ml-bench/sroie (images + .txt annotations whose lines
are `key：value`), runs RapidOCR on the first N matched image/annotation
pairs sorted by filename, and scores CER of the OCR text against the
concatenated annotation values (keys excluded - key-value extraction is a
separate downstream task; text fidelity is what is screened here).

  %TEMP%\\opencode\\ml-venv\\Scripts\\python sroie_bench.py
"""

import json
import re
import sys
import time
from pathlib import Path

CACHE = Path.home() / ".cache" / "mediclarity-ml-bench" / "sroie"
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


def load_pairs():
    images = {}
    for path in CACHE.rglob("*"):
        if path.is_file() and path.suffix.lower() in (".jpg", ".jpeg", ".png"):
            images[path.stem] = path
    pairs = []
    for txt in sorted(CACHE.rglob("*.txt")):
        stem = txt.stem
        if stem not in images:
            continue
        values = []
        for line in txt.read_text(encoding="utf-8", errors="replace").splitlines():
            parts = re.split(r"[：:]", line, maxsplit=1)
            values.append(parts[-1].strip())
        gt = " ".join(v for v in values if v)
        if gt:
            pairs.append((images[stem], gt))
        if len(pairs) >= LIMIT:
            break
    return pairs


def main():
    pairs = load_pairs()
    if not pairs:
        print(json.dumps({"dataset": "SROIE", "error": "no matched pairs found under " + str(CACHE)}))
        return
    from rapidocr_onnxruntime import RapidOCR

    engine = RapidOCR()
    started = time.perf_counter()
    total_chars = total_dist = 0
    norm = lambda t: " ".join(str(t).lower().split())  # noqa: E731
    for image, gt in pairs:
        result, _ = engine(str(image))
        hyp = "\n".join(item[1] for item in (result or []))
        total_dist += lev(norm(gt), norm(hyp))
        total_chars += max(len(norm(gt)), 1)
    print(
        json.dumps(
            {
                "dataset": "SROIE",
                "images": len(pairs),
                "engines": {
                    "rapidocr": {
                        "total_ms": round((time.perf_counter() - started) * 1000),
                        "cer": round(total_dist / total_chars, 4) if total_chars else None,
                    }
                },
            },
            indent=2,
        )
    )


if __name__ == "__main__":
    sys.exit(main())
