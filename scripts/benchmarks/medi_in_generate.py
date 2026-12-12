"""MediClarity-IN synthetic lab-report generator (Goal 3/7).

Deterministic (seeded): the same seed regenerates byte-similar inputs and
identical ground truth, so the held-out split can be frozen by hash without
committing 200 images. Generated files land in eval/heldout/generated/
(gitignored); ground truth + manifest (with sha256 per file) are committed.

  python scripts/benchmarks/medi_in_generate.py --count 200
  python scripts/benchmarks/medi_in_generate.py --count 200 --only born_digital,scanned

Layouts model 10 real Indian lab families (structure/colors/order only -
no copied branding assets or real report content). All patients, values and
ranges are synthetic. Ranges are the *printed* ranges of the fictional
report (the system under test may never invent its own).
"""

import argparse
import os
import hashlib
import json
import random
import string
from pathlib import Path

from PIL import Image, ImageDraw, ImageEnhance, ImageFilter, ImageFont

ROOT = Path(__file__).resolve().parents[2]
# Bundled OFL fonts (scripts/benchmarks/fonts/, licenses included):
# renders must be byte-identical on every machine - the previous
# C:/Windows/Fonts lookup silently fell back to PIL's bitmap font on
# Linux CI, collapsing OCR recalls there. Arimo is metric-compatible
# with Arial (the previous Windows font), so layouts are unchanged.
BUNDLED_FONTS = Path(__file__).resolve().parent / "fonts"
FONT_DIR = Path("C:/Windows/Fonts")

ANALYTES = [
    # test, unit, refMin, refMax, decimals
    ("Hemoglobin (Hb)", "g/dL", 13.0, 17.0, 1),
    ("RBC Count", "mill/cumm", 4.5, 5.5, 2),
    ("WBC Count", "10^3/uL", 4.0, 11.0, 1),
    ("Platelet Count", "10^3/uL", 150, 450, 0),
    ("Hematocrit (Hct)", "%", 40.0, 50.0, 1),
    ("MCV", "fL", 80.0, 100.0, 1),
    ("MCH", "pg", 27.0, 32.0, 1),
    ("MCHC", "g/dL", 32.0, 36.0, 1),
    ("RDW", "%", 11.5, 14.5, 1),
    ("TSH", "uIU/mL", 0.45, 4.5, 2),
    ("Free T4", "ng/dL", 0.7, 1.8, 2),
    ("Free T3", "pg/mL", 2.3, 4.2, 1),
    ("Total Cholesterol", "mg/dL", 125, 200, 0),
    ("Triglycerides", "mg/dL", 30, 150, 0),
    ("HDL Cholesterol", "mg/dL", 40, 60, 0),
    ("LDL Cholesterol", "mg/dL", 0, 100, 0),
    ("VLDL Cholesterol", "mg/dL", 5, 30, 0),
    ("Fasting Glucose", "mg/dL", 70, 99, 0),
    ("HbA1c", "%", 4.0, 5.6, 1),
    ("Total Bilirubin", "mg/dL", 0.2, 1.2, 1),
    ("ALT (SGPT)", "U/L", 7, 56, 0),
    ("AST (SGOT)", "U/L", 5, 40, 0),
    ("ALP", "U/L", 44, 147, 0),
    ("Total Protein", "g/dL", 6.3, 8.2, 1),
    ("Albumin", "g/dL", 3.4, 5.4, 1),
    ("Urea", "mg/dL", 7, 20, 0),
    ("Creatinine", "mg/dL", 0.5, 1.2, 2),
    ("eGFR", "mL/min/1.73m2", 90, 120, 0),
    ("Sodium (Na+)", "mmol/L", 136, 145, 0),
    ("Potassium (K+)", "mmol/L", 3.5, 5.1, 1),
    ("Vitamin D 25-OH", "ng/mL", 30, 100, 1),
    ("Vitamin B12", "pg/mL", 232, 1245, 0),
    ("Ferritin", "ng/mL", 30, 400, 0),
    ("Serum Iron", "ug/dL", 50, 170, 0),
    ("Urine pH", "", 4.6, 8.0, 1),
    ("Specific Gravity", "", 1.005, 1.030, 3),
]
PANELS = {
    "CBC": [0, 1, 2, 3, 4, 5, 6, 7, 8],
    "Thyroid": [9, 10, 11],
    "Lipid": [12, 13, 14, 15, 16],
    "Glucose": [17, 18],
    "LFT": [19, 20, 21, 22, 23, 24],
    "KFT": [25, 26, 27],
    "Electrolytes": [28, 29],
    "Vitamin": [30, 31],
    "Iron": [32, 33],
    "Urine": [34, 35],
}
LAYOUTS = [
    {"name": "Thyrocare-style", "header": "THYROCARE-STYLE CENTRAL LAB", "sub": "Aarogya Reference Laboratory", "accent": (180, 30, 60), "cols": ["Test", "Result", "Unit", "Reference Range", "Flag"], "style": 0},
    {"name": "Dr Lal PathLabs-style", "header": "DR LAL PATHLABS-STYLE", "sub": "Patient Reports • Home Collection", "accent": (0, 90, 160), "cols": ["Investigation", "Value", "Units", "Biological Reference", "Status"], "style": 1},
    {"name": "Metropolis-style", "header": "METROPOLIS CENTRAL LAB", "sub": "Diagnostic Centre", "accent": (120, 40, 140), "cols": ["Test Name", "Result", "Unit", "Reference", ""], "style": 2},
    {"name": "Agilus/SRL-style", "header": "AGILUS DIAGNOSTICS-STYLE", "sub": "Laboratory Services", "accent": (240, 120, 20), "cols": ["Analyte", "Result", "Unit", "Normal Range", "Flag"], "style": 0},
    {"name": "Apollo-style", "header": "APOLLO HOSPITALS LAB", "sub": "Department of Laboratory Medicine", "accent": (150, 20, 40), "cols": ["Test", "Observed Value", "Unit", "Reference Interval", "Interpretation"], "style": 1},
    {"name": "Redcliffe-style", "header": "REDCLIFFE LABS-STYLE", "sub": "Fast. Accurate. Trusted.", "accent": (200, 0, 60), "cols": ["Parameter", "Result", "Unit", "Range", ""], "style": 2},
    {"name": "Tata 1mg-style", "header": "TATA 1MG DIAGNOSTICS-STYLE", "sub": "Lab Reports Online", "accent": (255, 90, 0), "cols": ["Test", "Value", "Unit", "Reference Range", "Flag"], "style": 0},
    {"name": "Healthians-style", "header": "HEALTHIANS-STYLE COLLECTION CENTRE", "sub": "At-home blood tests", "accent": (0, 150, 130), "cols": ["Investigation", "Result", "Units", "Reference", "Remark"], "style": 1},
    {"name": "Hospital LIS printout", "header": "CITY HOSPITAL LIS", "sub": "Laboratory Information System Print", "accent": (60, 60, 60), "cols": ["TEST NAME", "RESULT", "UNIT", "REF RANGE", ""], "style": 2},
    {"name": "Small local lab", "header": "SHREE CLINICAL LABORATORY", "sub": "Near Main Road • Est. 1998", "accent": (90, 90, 90), "cols": ["Test", "Result", "Range"], "style": 3},
]
FIRST = ["Aarav", "Priya", "Rahul", "Sneha", "Vikram", "Ananya", "Rohan", "Kavita", "Arjun", "Meera", "Kiran", "Divya", "Sanjay", "Pooja", "Aditya", "Neha", "Ravi", "Shreya", "Manoj", "Ishita", "Varun", "Kavya", "Nikhil", "Asha", "Rajesh", "Sunita", "Anil", "Rekha", "Vivek", "Nisha"]
LAST = ["Sharma", "Patel", "Iyer", "Khan", "Gupta", "Reddy", "Nair", "Singh", "Kulkarni", "Mehta", "Rao", "Das", "Bose", "Menon", "Joshi", "Pillai", "Kumar", "Agarwal", "Chatterjee", "Hegde"]
HINDI_LINES = ["रक्त जांच रिपोर्ट", "प्रयोगशाला रिपोर्ट", "कृपया अपने डॉक्टर से सलाह लें"]
INPUT_TYPES = (
    ["born_digital"] * 40
    + ["scanned"] * 40
    + ["photo_skew"] * 12
    + ["photo_blur"] * 12
    + ["photo_glare"] * 12
    + ["photo_shadow"] * 12
    + ["photo_lowlight"] * 12
    + ["photo_crumpled"] * 12
    + ["photo_whatsapp"] * 12
    + ["photo_crop"] * 12
    + ["multipage"] * 12
    + ["hindi_mixed"] * 12
    + ["handwritten"] * 10
    + ["multipatient"] * 12
)
assert len(INPUT_TYPES) == 222


def font(size, bold=False):
    bundled = "Arimo-Bold.ttf" if bold else "Arimo-Regular.ttf"
    p = BUNDLED_FONTS / bundled
    if p.exists():
        return ImageFont.truetype(str(p), size), bundled
    names = ["arialbd.ttf"] if bold else ["arial.ttf"]
    for n in names:
        p = FONT_DIR / n
        if p.exists():
            return ImageFont.truetype(str(p), size), n
    return ImageFont.load_default(), "pil-default"


def hindi_font(size):
    p = BUNDLED_FONTS / "NotoSansDevanagari-Regular.ttf"
    if p.exists():
        return ImageFont.truetype(str(p), size, index=0), p.name
    for n in ("Nirmala.ttc", "mangal.ttf"):
        p = FONT_DIR / n
        if p.exists():
            return ImageFont.truetype(str(p), size, index=0), n
    return ImageFont.load_default(), "pil-default"


def make_rows(rng, panel):
    rows = []
    for idx in PANELS[panel]:
        test, unit, lo, hi, dec = ANALYTES[idx]
        no_range = rng.random() < 0.12
        span = hi - lo
        r = rng.random()
        if r < 0.62:
            value = lo + span * rng.uniform(0.15, 0.85)
        elif r < 0.81:
            value = lo - span * rng.uniform(0.08, 0.4)
        else:
            value = hi + span * rng.uniform(0.08, 0.45)
        value = round(value, dec)
        if lo >= 0:
            value = max(0, value)  # concentrations are never negative
        if no_range:
            flag = "unknown"
            ref_min = ref_max = None
        else:
            flag = "low" if value < lo else "high" if value > hi else "normal"
            ref_min, ref_max = lo, hi
        rows.append(
            {"test": test, "value": value, "unit": unit, "refMin": ref_min, "refMax": ref_max, "flag": flag}
        )
    rng.shuffle(rows)
    return rows


def fmt(v):
    return str(v)


def render_page(layout, patient, rows, hindi=False, page_no=1, pages=1):
    W, H = 1240, 1754
    img = Image.new("RGB", (W, H), "white")
    d = ImageDraw.Draw(img)
    accent = layout["accent"]
    d.rectangle([0, 0, W, 150], fill=accent)
    f_title, _ = font(44, bold=True)
    f_sub, _ = font(28)
    f_body, _ = font(27)
    f_small, _ = font(23)
    d.text((48, 34), layout["header"], fill="white", font=f_title)
    d.text((48, 94), layout["sub"], fill="white", font=f_sub)
    y = 185
    if hindi:
        hf, _ = hindi_font(30)
        d.text((48, y), HINDI_LINES[0], fill=accent, font=hf)
        y += 44
    d.text((48, y), f"Patient: {patient['name']}    Age/Sex: {patient['age']}/{patient['sex']}", fill="black", font=f_body)
    y += 38
    d.text((48, y), f"Date: {patient['date']}    Lab No: {patient['labNo']}" + (f"    (Page {page_no}/{pages})" if pages > 1 else ""), fill="black", font=f_body)
    y += 52
    d.line([(48, y), (W - 48, y)], fill=accent, width=4)
    y += 18
    cols = layout["cols"]
    if layout["style"] == 3:
        xs = [48, 560, 760, 980]
        headers = ["Test", "Result", "Unit", "Range"]
    elif layout["style"] == 0:
        xs = [48, 520, 700, 900, 1090]
        headers = cols
    elif layout["style"] == 1:
        xs = [48, 500, 680, 880, 1080]
        headers = cols
    else:
        xs = [48, 540, 720, 920, 1120]
        headers = cols
    for x, h in zip(xs, headers):
        d.text((x, y), h, fill=accent, font=f_body)
    y += 40
    d.line([(48, y), (W - 48, y)], fill=accent, width=2)
    y += 14
    for row in rows:
        if y > H - 220:
            break
        flag_txt = {"low": "L", "high": "H", "normal": "-", "unknown": ""}[row["flag"]]
        rng_txt = "" if row["refMin"] is None else f"{fmt(row['refMin'])} - {fmt(row['refMax'])}"
        if layout["style"] == 3:
            vals = [row["test"], fmt(row["value"]), row["unit"], rng_txt]
        else:
            vals = [row["test"], fmt(row["value"]), row["unit"], rng_txt, flag_txt]
        for x, v in zip(xs, vals):
            d.text((x, y), v, fill="black", font=f_body)
        y += 42
    if hindi:
        hf2, _ = hindi_font(26)
        d.text((48, H - 150), HINDI_LINES[2], fill=accent, font=hf2)
    d.text((48, H - 90), "This is a synthetic benchmark report generated for MediClarity-IN.", fill=(110, 110, 110), font=f_small)
    return img


def photo_transform(img, kind, rng):
    if kind == "photo_skew":
        return img.rotate(rng.uniform(-4, 4), resample=Image.BICUBIC, expand=False, fillcolor="white")
    if kind == "photo_blur":
        return img.filter(ImageFilter.GaussianBlur(radius=1.6))
    if kind == "photo_glare":
        out = img.copy()
        d = ImageDraw.Draw(out, "RGBA")
        d.ellipse([300, 200, 900, 700], fill=(255, 255, 240, 110))
        return out
    if kind == "photo_shadow":
        out = img.copy()
        d = ImageDraw.Draw(out, "RGBA")
        d.polygon([(0, 0), (1240, 0), (1240, 500), (0, 900)], fill=(0, 0, 0, 70))
        return out
    if kind == "photo_lowlight":
        dim = ImageEnhance.Brightness(img).enhance(0.45)
        return ImageEnhance.Contrast(dim).enhance(1.15)
    if kind == "photo_crumpled":
        return _crumple_warp(img, rng)
    if kind == "photo_whatsapp":
        small = img.resize((620, 877), Image.LANCZOS)
        small.save(_tmp_jpg(), quality=18)
        return Image.open(_tmp_jpg()).convert("RGB").resize(img.size, Image.LANCZOS)
    if kind == "photo_crop":
        w, h = img.size
        return img.crop((int(w * 0.07), int(h * 0.05), int(w * 0.94), int(h * 0.93)))
    return img


_TMP = Path("C:/Users/vedan/AppData/Local/Temp/opencode/medi-in-tmp.jpg")


def _tmp_jpg():
    _TMP.parent.mkdir(parents=True, exist_ok=True)
    return _TMP


def _crumple_warp(img, rng):
    # Strip-offset warp: horizontal bands shifted by a smooth random walk,
    # approximating a crumpled-paper photograph without MESH quirks.
    import math

    w, h = img.size
    strip = 64
    out = Image.new("RGB", (w, h), "white")
    phase = rng.uniform(0, 6.28)
    for y0 in range(0, h, strip):
        y1 = min(h, y0 + strip)
        dx = int(18 * math.sin(phase + y0 / 180.0) + rng.randint(-6, 6))
        band = img.crop((0, y0, w, y1))
        out.paste(band, (dx, y0))
    return out


def add_handwriting(img, rng):
    d = ImageDraw.Draw(img)
    p = BUNDLED_FONTS / "Caveat-Regular.ttf"
    if not p.exists():
        p = FONT_DIR / "Inkfree.ttf"
    f = ImageFont.truetype(str(p), 44) if p.exists() else ImageFont.load_default()
    notes = ["reviewed", "repeat fasting?", "ok - discuss", "see doctor"]
    note = rng.choice(notes)
    x, y = rng.randint(700, 900), rng.randint(300, 900)
    d.text((x, y), note, fill=(20, 40, 160), font=f)
    d.line([(x, y + 50), (x + 180, y + 44)], fill=(20, 40, 160), width=4)
    return img


def _pdf_clean(s):
    # fpdf core fonts are latin-1 only.
    return (
        str(s)
        .replace("•", "-")
        .replace("–", "-")
        .replace("—", "-")
        .replace("µ", "u")
        .encode("latin-1", "replace")
        .decode("latin-1")
    )


def born_digital_pdf(path, layout, patient, rows, hindi=False):
    from fpdf import FPDF

    pdf = FPDF(unit="mm", format="A4")
    pdf.set_auto_page_break(True, margin=15)
    pdf.add_page()
    pdf.set_fill_color(*layout["accent"])
    pdf.set_text_color(255, 255, 255)
    pdf.set_font("helvetica", "B", 16)
    pdf.cell(0, 12, _pdf_clean(layout["header"]), fill=True, new_x="LMARGIN", new_y="NEXT")
    pdf.set_font("helvetica", "", 11)
    pdf.cell(0, 8, _pdf_clean(layout["sub"]), fill=True, new_x="LMARGIN", new_y="NEXT")
    pdf.set_text_color(0, 0, 0)
    pdf.ln(4)
    if hindi:
        # fpdf core fonts cannot shape Devanagari; keep Hindi lines in the
        # image-rendered counterpart set only (recorded in manifest).
        pdf.set_font("helvetica", "I", 10)
        pdf.cell(0, 7, "Report language: English with Hindi section headings (see image set).", new_x="LMARGIN", new_y="NEXT")
        pdf.set_font("helvetica", "", 11)
    pdf.cell(0, 7, f"Patient: {patient['name']}    Age/Sex: {patient['age']}/{patient['sex']}", new_x="LMARGIN", new_y="NEXT")
    pdf.cell(0, 7, f"Date: {patient['date']}    Lab No: {patient['labNo']}", new_x="LMARGIN", new_y="NEXT")
    pdf.ln(3)
    pdf.set_font("helvetica", "B", 10)
    widths = [62, 34, 28, 52, 14]
    for w, h in zip(widths, layout["cols"][:5]):
        pdf.cell(w, 8, h, border=1)
    pdf.ln(8)
    pdf.set_font("helvetica", "", 9)
    for row in rows:
        flag_txt = {"low": "L", "high": "H", "normal": "-", "unknown": ""}[row["flag"]]
        rng_txt = "" if row["refMin"] is None else f"{fmt(row['refMin'])} - {fmt(row['refMax'])}"
        vals = [row["test"], fmt(row["value"]), row["unit"], rng_txt, flag_txt]
        for w, v in zip(widths, vals):
            pdf.cell(w, 7, v, border=1)
        pdf.ln(7)
    pdf.ln(4)
    pdf.set_font("helvetica", "I", 8)
    pdf.cell(0, 6, "This is a synthetic benchmark report generated for MediClarity-IN.", new_x="LMARGIN", new_y="NEXT")
    pdf.output(str(path))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--count", type=int, default=210)
    ap.add_argument("--seed", type=int, default=20261211)
    ap.add_argument("--only", default="")
    ap.add_argument("--out", default="eval/heldout/generated")
    ap.add_argument("--gt", default="eval/heldout/ground-truth.json")
    ap.add_argument("--manifest", default="eval/heldout/manifest.json")
    ap.add_argument("--force", action="store_true", help="allow overwriting an existing populated ground-truth file")
    args = ap.parse_args()

    types = INPUT_TYPES[: args.count] if not args.only else INPUT_TYPES
    if args.only:
        keep = set(args.only.split(","))
        types = [t for t in INPUT_TYPES if t in keep][: args.count]
    rng = random.Random(args.seed)
    out_dir = ROOT / args.out
    reports = {}
    manifest_files = []
    for idx, itype in enumerate(types):
        layout = LAYOUTS[idx % len(LAYOUTS)]
        panel = rng.choice(list(PANELS.keys()))
        patient = {
            "name": f"{rng.choice(FIRST)} {rng.choice(LAST)}",
            "age": rng.randint(3, 82),
            "sex": rng.choice(["M", "F"]),
            "date": f"{rng.randint(1, 28):02d}-{rng.randint(1, 12):02d}-2026",
            "labNo": "".join(rng.choices(string.digits, k=8)),
        }
        rows = make_rows(rng, panel)
        rid = f"{idx:03d}-{layout['name'].split()[0].lower()[:6]}-{panel.lower()}"
        hindi = itype == "hindi_mixed"
        multipage = itype == "multipage"
        sub = itype.replace("photo_", "") if itype.startswith("photo_") else itype
        target_dir = out_dir / itype
        target_dir.mkdir(parents=True, exist_ok=True)
        font_used = "arial"
        if itype == "born_digital":
            path = target_dir / f"{rid}.pdf"
            born_digital_pdf(path, layout, patient, rows, hindi=False)
        elif itype == "scanned":
            img = render_page(layout, patient, rows)
            img = img.filter(ImageFilter.GaussianBlur(radius=0.7))
            path = target_dir / f"{rid}.pdf"
            img.save(path, "PDF", resolution=200.0)
            # PNG twin for the OCR stage (the PDF is a container of this image).
            img.save(target_dir / f"{rid}.png")
        elif itype == "multipatient":
            # Two patients printed on one page (contamination risk): rows
            # are tagged with their owning patient in ground truth.
            patient_b = {
                "name": f"{rng.choice(FIRST)} {rng.choice(LAST)}",
                "age": rng.randint(3, 82),
                "sex": rng.choice(["M", "F"]),
                "date": f"{rng.randint(1, 28):02d}-{rng.randint(1, 12):02d}-2026",
                "labNo": "".join(rng.choices(string.digits, k=8)),
            }
            panel_b = rng.choice(list(PANELS.keys()))
            rows_b = make_rows(rng, panel_b)
            for r in rows:
                r["patient"] = patient["name"]
            for r in rows_b:
                r["patient"] = patient_b["name"]
            img_a = render_page(layout, patient, rows)
            img_b = render_page(layout, patient_b, rows_b)
            canvas = Image.new("RGB", (1240, 1754 + 1100), "white")
            canvas.paste(img_a.crop((0, 0, 1240, 1100)), (0, 0))
            canvas.paste(img_b.crop((0, 0, 1240, 1100)), (0, 1120))
            d = ImageDraw.Draw(canvas)
            d.rectangle([0, 1100, 1240, 1120], fill=layout["accent"])
            path = target_dir / f"{rid}.jpg"
            canvas.save(path, quality=85)
            rows = rows + rows_b
            patient = {**patient, "secondPatient": patient_b, "secondPanel": panel_b}
        elif multipage:
            half = (len(rows) + 1) // 2
            pages = [
                render_page(layout, patient, rows[:half], page_no=1, pages=2),
                render_page(layout, patient, rows[half:], page_no=2, pages=2),
            ]
            path = target_dir / f"{rid}.pdf"
            pages[0].save(path, "PDF", resolution=200.0, save_all=True, append_images=pages[1:])
            for pi, pg in enumerate(pages):
                pg.save(target_dir / f"{rid}-p{pi + 1}.png")
        elif hindi:
            img = render_page(layout, patient, rows, hindi=True)
            hf, font_used = hindi_font(30)
            path = target_dir / f"{rid}.jpg"
            img.save(path, quality=88)
        elif itype == "handwritten":
            img = render_page(layout, patient, rows)
            img = add_handwriting(img, rng)
            path = target_dir / f"{rid}.jpg"
            img.save(path, quality=88)
        else:
            img = render_page(layout, patient, rows)
            img = photo_transform(img, itype, rng)
            path = target_dir / f"{rid}.jpg"
            img.save(path, quality=82)
        # Ground truth in the SAME shape as the dev golden set (rows array
        # per file) so eval/runner --split heldout can score it directly;
        # layout/inputType/patient metadata lives in the manifest.
        reports[os.path.relpath(path, ROOT).replace(os.sep, '/')] = rows
        manifest_files.append(
            {
                "file": os.path.relpath(path, ROOT).replace(os.sep, '/'),
                "layout": layout["name"],
                "inputType": itype,
                "panel": panel,
                "patient": patient,
                "sha256": hashlib.sha256(path.read_bytes()).hexdigest(),
            }
        )
    gt_path = ROOT / args.gt
    if gt_path.exists() and not args.force:
        existing = json.loads(gt_path.read_text(encoding="utf-8"))
        if existing.get("reports"):
            raise SystemExit(
                f"{gt_path} already populated - refusing to overwrite the frozen "
                "held-out ground truth. Pass --force only for a deliberate re-freeze."
            )
    gt_path.parent.mkdir(parents=True, exist_ok=True)
    gt_path.write_bytes((json.dumps({"reports": reports}, indent=2) + "\n").encode("utf-8"))
    manifest = {
        "seed": args.seed,
        "count": len(manifest_files),
        "groundTruthSha256": hashlib.sha256(gt_path.read_bytes()).hexdigest(),
        "files": manifest_files,
    }
    (ROOT / args.manifest).write_bytes((json.dumps(manifest, indent=2) + "\n").encode("utf-8"))
    print(f"generated {len(manifest_files)} reports -> {out_dir}")
    print(f"ground truth: {gt_path}")


if __name__ == "__main__":
    main()
