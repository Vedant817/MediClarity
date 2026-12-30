"""F-SU-51: stitch-width OCR tradeoff eval (cloud runners only, ADR-0021).

The client stitches multi-photo uploads at STITCH_TARGET_WIDTH=1600
(src/lib/image-stitch.ts, never upscaling, 24px white gap, JPEG 0.92).
Whether 1600 loses OCR recall vs a wider stitch (2400) was never
measured. This script composites pairs of MediClarity-IN photo
fixtures exactly the way the client does, OCRs them with RapidOCR,
and scores value recall per width against each single-page native
baseline. Same scoring across conditions makes the RELATIVE delta
the decision signal (absolute recall is optimistic: value-token
matching, no unit/context checks).

Run on GitHub runners via the stitch-screen job in
.github/workflows/ocr-screening.yml (no local ML on the dev PC).
Reads the committed manifest + ground truth; writes nothing into
eval/heldout (composites go to a temp dir).
"""

import argparse
import json
import re
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
GAP_PX = 24
JPEG_QUALITY = 92


def normalize(text: object) -> str:
    s = str(text).lower().replace(",", "").replace(" ", "")
    return re.sub(r"[^0-9a-z./-]", "", s)


def value_forms(value: object) -> list[str]:
    forms = {normalize(value)}
    if isinstance(value, float) and value.is_integer():
        forms.add(normalize(int(value)))
    if isinstance(value, int):
        forms.add(normalize(float(value)))
    # Drop degenerate tokens that match any OCR output ("0", "5" alone).
    return sorted(f for f in forms if len(f) >= 2)


def row_recall(rows: list, ocr_text: str) -> dict:
    haystack = normalize(ocr_text)
    total = 0
    hit = 0
    for row in rows:
        if not isinstance(row, dict) or "value" not in row:
            continue
        forms = [f for f in value_forms(row["value"]) if f]
        if not forms:
            continue
        total += 1
        if any(f in haystack for f in forms):
            hit += 1
    return {"expected": total, "hit": hit}


def composite(images: list[Path], target_width: int, out_path: Path) -> None:
    from PIL import Image

    opened = []
    placements = []
    y = 0
    for path in images:
        img = Image.open(path).convert("RGB")
        opened.append(img)
        scale = min(1.0, target_width / img.width)
        w = max(1, round(img.width * scale))
        h = max(1, round(img.height * scale))
        placements.append((y, w, h))
        y += h + GAP_PX
    canvas = Image.new("RGB", (target_width, y - GAP_PX), (255, 255, 255))
    for img, (py, w, h) in zip(opened, placements):
        canvas.paste(img.resize((w, h), Image.LANCZOS), (0, py))
    canvas.save(out_path, "JPEG", quality=JPEG_QUALITY)


def ocr_text(engine, path: Path) -> str:
    result, _ = engine(str(path))
    return "\n".join(item[1] for item in (result or []))


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--manifest", default="eval/heldout/manifest.json")
    ap.add_argument("--gt", default="eval/heldout/ground-truth.json")
    ap.add_argument("--widths", default="1200,1600,2400")
    ap.add_argument("--pairs", type=int, default=6)
    ap.add_argument("--out", default="stitch-eval.json")
    args = ap.parse_args()

    manifest = json.loads((ROOT / args.manifest).read_text(encoding="utf-8"))
    gt = json.loads((ROOT / args.gt).read_text(encoding="utf-8"))["reports"]
    photos = [
        f
        for f in manifest["files"]
        if str(f.get("inputType", "")).startswith("photo_")
        and str(f.get("file", "")).lower().endswith((".jpg", ".jpeg", ".png"))
    ]
    photo_files = [f["file"] for f in photos]
    print(f"photo fixtures available: {len(photo_files)}")
    if len(photo_files) < 4:
        print("ERROR: need at least 4 photo fixtures (run medi_in_generate.py first)")
        return 1

    from rapidocr_onnxruntime import RapidOCR

    engine = RapidOCR()
    widths = [int(w) for w in args.widths.split(",") if w.strip()]
    pair_count = min(args.pairs, len(photo_files) // 2)
    pairs = [(photo_files[i * 2], photo_files[i * 2 + 1]) for i in range(pair_count)]

    results: dict = {"pairs": [], "widths": {}}
    singles_expected = singles_hit = 0
    with tempfile.TemporaryDirectory(prefix="stitch-eval-") as tmp:
        tmp_dir = Path(tmp)
        for pi, (a_rel, b_rel) in enumerate(pairs):
            pair_entry = {"pair": [a_rel, b_rel], "widths": {}}
            expected_rows = list(gt.get(a_rel, [])) + list(gt.get(b_rel, []))
            # Singles baseline at native resolution.
            single_hit = 0
            single_total = 0
            for rel in (a_rel, b_rel):
                scored = row_recall(gt.get(rel, []), ocr_text(engine, ROOT / rel))
                single_total += scored["expected"]
                single_hit += scored["hit"]
            singles_expected += single_total
            singles_hit += single_hit
            pair_entry["singles_native"] = {"expected": single_total, "hit": single_hit}
            for width in widths:
                comp = tmp_dir / f"pair{pi}-w{width}.jpg"
                composite([ROOT / a_rel, ROOT / b_rel], width, comp)
                scored = row_recall(expected_rows, ocr_text(engine, comp))
                pair_entry["widths"][str(width)] = scored
                agg = results["widths"].setdefault(
                    str(width), {"expected": 0, "hit": 0}
                )
                agg["expected"] += scored["expected"]
                agg["hit"] += scored["hit"]
            results["pairs"].append(pair_entry)
            print(f"pair {pi}: {Path(a_rel).name} + {Path(b_rel).name} done")

    def pct(hit: int, total: int) -> float:
        return round(100.0 * hit / total, 1) if total else 0.0

    summary = {
        "singles_native": {
            "expected": singles_expected,
            "hit": singles_hit,
            "recall_pct": pct(singles_hit, singles_expected),
        },
        "widths": {
            w: {**v, "recall_pct": pct(v["hit"], v["expected"])}
            for w, v in sorted(results["widths"].items(), key=lambda kv: int(kv[0]))
        },
    }
    results["summary"] = summary
    print("\nSTITCH OCR EVAL (RapidOCR, value-token recall)")
    print(
        f"  singles native : {summary['singles_native']['hit']}/"
        f"{summary['singles_native']['expected']} = {summary['singles_native']['recall_pct']}%"
    )
    for w, v in summary["widths"].items():
        print(f"  stitched @{w}px : {v['hit']}/{v['expected']} = {v['recall_pct']}%")
    out_path = ROOT / args.out
    out_path.write_text(json.dumps(results, indent=2), encoding="utf-8")
    print(f"wrote {out_path}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
