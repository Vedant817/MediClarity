"""OmniDocBench public-benchmark OCR scoring (Goal 3/7 suite 2).

Downloads once via huggingface_hub to
~/.cache/mediclarity-ml-bench/opendatalab__OmniDocBench, then scores a
deterministic subset (first 15 English pages with >500 chars of text-block
ground truth, equation subsets excluded) with RapidOCR and docTR.
CER is whitespace-normalized lowercase over concatenated text/title block
text in reading order; equations/latex are excluded by construction
(text-only CER - stated wherever the number is cited).

  %TEMP%\\opencode\\ml-venv\\Scripts\\python scripts/benchmarks/public_ocr_bench.py
"""

import json
import time
from pathlib import Path

CACHE = Path.home() / ".cache" / "mediclarity-ml-bench" / "opendatalab__OmniDocBench"
LIMIT = 15
TEXT_CATS = {"text_block", "title", "reference", "list_group"}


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


def load_subset():
    pages = json.loads((CACHE / "OmniDocBench.json").read_text(encoding="utf-8"))
    index = {}
    for path in CACHE.rglob("*.png"):
        index.setdefault(path.name, path)
    subset = []
    for page in pages:
        attr = page.get("page_info", {}).get("page_attribute", {})
        if attr.get("language") != "english":
            continue
        if "equation" in str(attr.get("subset", "")):
            continue
        blocks = [
            d
            for d in page.get("layout_dets", [])
            if d.get("category_type") in TEXT_CATS and d.get("text") and not d.get("ignore")
        ]
        blocks.sort(key=lambda d: d.get("order", 0))
        gt = " ".join(d["text"] for d in blocks)
        if len(gt) <= 500:
            continue
        image = index.get(page["page_info"]["image_path"])
        if image is None:
            continue
        subset.append((image, gt, attr))
        if len(subset) >= LIMIT:
            break
    return subset


def run_rapidocr(paths):
    from rapidocr_onnxruntime import RapidOCR

    engine = RapidOCR()
    out = {}
    for p in paths:
        result, _ = engine(str(p))
        out[str(p)] = "\n".join(item[1] for item in (result or []))
    return out


def run_doctr(paths):
    from doctr.io import DocumentFile
    from doctr.models import ocr_predictor

    predictor = ocr_predictor(pretrained=True)
    out = {}
    for p in paths:
        doc = DocumentFile.from_images(str(p))
        result = predictor(doc)
        lines = []
        for page in result.pages:
            for block in page.blocks:
                for line in block.lines:
                    lines.append(" ".join(w.value for w in line.words))
        out[str(p)] = "\n".join(lines)
    return out


def main():
    subset = load_subset()
    paths = [p for p, _gt, _attr in subset]
    gts = [gt for _p, gt, _attr in subset]
    engines = {}
    for name, runner in (("rapidocr", run_rapidocr), ("doctr", run_doctr)):
        started = time.perf_counter()
        try:
            engines[name] = (runner(paths), round((time.perf_counter() - started) * 1000))
        except Exception as err:  # noqa: BLE001
            engines[name] = ({}, f"{type(err).__name__}: {err}"[:200])
    summary = {"dataset": "OmniDocBench (opendatalab)", "images": len(paths), "engines": {}}
    norm = lambda t: " ".join(str(t).lower().split())  # noqa: E731
    for name, (texts, ms) in engines.items():
        if not texts:
            summary["engines"][name] = {"error": str(ms)[:200]}
            continue
        total_chars = total_dist = 0
        for p, gt in zip(paths, gts):
            total_dist += lev(norm(gt), norm(texts.get(str(p), "")))
            total_chars += max(len(norm(gt)), 1)
        summary["engines"][name] = {
            "total_ms": ms,
            "cer": round(total_dist / total_chars, 4) if total_chars else None,
        }
    print(json.dumps(summary, indent=2))


if __name__ == "__main__":
    main()
