"""Open CPU STT/TTS/OCR benchmark (Goal 2/7 gap C).

Run with the isolated ML venv (keeps the app's node_modules clean).
Pinned deps: scripts/benchmarks/requirements-ml.txt. On this machine the
venv lives at %TEMP%\\opencode\\ml-venv (PowerShell: $env:TEMP\\opencode\\ml-venv):

  python -m venv %TEMP%\\opencode\\ml-venv
  %TEMP%\\opencode\\ml-venv\\Scripts\\pip install -r scripts/benchmarks/requirements-ml.txt
  %TEMP%\\opencode\\ml-venv\\Scripts\\python scripts/benchmarks/ml_bench.py

First run downloads models (Piper voices + Whisper weights) into
~/.cache/mediclarity-ml-bench and the Hugging Face cache; results
(including a machine block: platform, CPUs, library versions, OCR font)
are written to that cache dir as ml-bench-results.json. The committed
copy at scripts/benchmarks/ml-bench-results.json is the recorded run.

Measures, on this machine (CPU only, no paid APIs):
- STT: faster-whisper base vs small (int8) transcribing Piper-synthesized
  English + Hindi sentences; word error rate against the source text.
- TTS: Piper synthesis latency per sentence (en_US-lessac-medium,
  hi_IN-pratham-medium); intelligibility is the STT round-trip WER above.
- OCR: rapidocr-onnxruntime (PP-OCR, ONNX) on a PIL-rendered lab-report
  image built from the first dev golden report's printed rows; scores
  printed test names found and printed value tokens found. Comparable to
  the recorded Tesseract.js result (F1 0.837, digit corruption) in
  docs/research/FEATURES.md.
"""

import json
import re
import time
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
CACHE = Path.home() / ".cache" / "mediclarity-ml-bench"
CACHE.mkdir(parents=True, exist_ok=True)
PIPER_VOICES = {
    "en": "https://huggingface.co/rhasspy/piper-voices/resolve/main/en/en_US/lessac/medium/en_US-lessac-medium.onnx",
    "hi": "https://huggingface.co/rhasspy/piper-voices/resolve/main/hi/hi_IN/pratham/medium/hi_IN-pratham-medium.onnx",
}
SENTENCES = {
    "en": "Your HbA1c is 6.8 percent. Please meet your doctor to discuss this result.",
    "hi": "आपका हीमोग्लोबिन ए1सी छह दशमलव आठ प्रतिशत है। कृपया अपने डॉक्टर से सलाह लें।",
}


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


def normalize_words(text):
    text = text.lower()
    text = re.sub(r"[^\w\s]", " ", text, flags=re.UNICODE)
    return [w for w in text.split() if w]


def wer(reference, hypothesis):
    ref, hyp = normalize_words(reference), normalize_words(hypothesis)
    if not ref:
        return 0.0
    return lev(ref, hyp) / len(ref)


def download(url, dest):
    if dest.exists():
        return dest
    print(f"downloading {url.split('/')[-1]} ...", flush=True)
    with urllib.request.urlopen(url, timeout=180) as response, open(dest, "wb") as fh:
        while True:
            chunk = response.read(1 << 20)
            if not chunk:
                break
            fh.write(chunk)
    return dest


def synthesize(lang, text):
    # In-process API, not the CLI: piper's stdin path decodes with the
    # locale codec and mangles non-ASCII (Hindi) input on Windows.
    import wave

    from piper_tts import PiperVoice

    model = download(PIPER_VOICES[lang], CACHE / f"piper-{lang}.onnx")
    config = download(PIPER_VOICES[lang] + ".json", CACHE / f"piper-{lang}.onnx.json")
    out = CACHE / f"tts-{lang}.wav"
    voice = PiperVoice.load(str(model), str(config))
    started = time.perf_counter()
    chunks = list(voice.synthesize(text))
    with wave.open(str(out), "wb") as wf:
        if chunks:
            first = chunks[0]
            wf.setnchannels(first.sample_channels)
            wf.setsampwidth(first.sample_width)
            wf.setframerate(first.sample_rate)
        for chunk in chunks:
            wf.writeframes(chunk.audio_int16_bytes)
    return out, (time.perf_counter() - started) * 1000


def bench_stt_tts():
    from faster_whisper import WhisperModel

    results = {}
    wavs = {}
    for lang, sentence in SENTENCES.items():
        wav, ms = synthesize(lang, sentence)
        wavs[lang] = wav
        results.setdefault("tts", {})[lang] = {"ms": round(ms), "chars_per_s": round(len(sentence) / (ms / 1000))}
    for size in ("base", "small"):
        model = WhisperModel(size, device="cpu", compute_type="int8")
        for lang, sentence in SENTENCES.items():
            # Feed samples as numpy audio: faster-whisper's filepath decode
            # goes through PyAV, whose version here lacks the kwarg it passes.
            import wave as wavemod

            import numpy as np

            with wavemod.open(str(wavs[lang]), "rb") as wf:
                frames = np.frombuffer(wf.readframes(wf.getnframes()), dtype=np.int16)
                audio = frames.astype(np.float32) / 32768.0
            started = time.perf_counter()
            segments, _info = model.transcribe(audio, language=lang)
            text = "".join(s.text for s in segments).strip()
            ms = (time.perf_counter() - started) * 1000
            results.setdefault("stt", {})[f"{size}-{lang}"] = {
                "ms": round(ms),
                "wer": round(wer(sentence, text), 3),
                "transcript": text,
            }
    return results


def render_report_image():
    from PIL import Image, ImageDraw, ImageFont

    ground = json.loads((ROOT / "eval/dataset/ground-truth.json").read_text(encoding="utf-8"))
    first = next(iter(ground["reports"].values()))
    img = Image.new("RGB", (1400, 120 + 44 * len(first)), "white")
    draw = ImageDraw.Draw(img)
    try:
        font = ImageFont.truetype("arial.ttf", 30)
        title_font = ImageFont.truetype("arialbd.ttf", 34)
        font_name = "arial.ttf/arialbd.ttf"
    except OSError:
        font = ImageFont.load_default()
        title_font = font
        font_name = "PIL default bitmap"
    draw.text((40, 30), "MEDILAB DIAGNOSTICS - Laboratory Report", fill="black", font=title_font)
    y = 95
    for row in first:
        rng = ""
        if row.get("refMin") is not None and row.get("refMax") is not None:
            rng = f"({row['refMin']} - {row['refMax']})"
        flag = str(row.get("flag", "")).upper()
        draw.text((40, y), f"{row['test']}  {row['value']} {row['unit']}  {rng}  {flag}", fill="black", font=font)
        y += 44
    out = CACHE / "report.png"
    img.save(out)
    return out, first, font_name


def bench_ocr():
    from rapidocr_onnxruntime import RapidOCR

    image, truth, font_name = render_report_image()
    engine = RapidOCR()
    started = time.perf_counter()
    result, _elapse = engine(str(image))
    ms = (time.perf_counter() - started) * 1000
    text = "\n".join(item[1] for item in (result or []))
    low = text.lower()
    names_found = sum(1 for row in truth if row["test"].lower() in low)
    values_found = sum(1 for row in truth if str(row["value"]).lower() in low)
    # Strict row pass (SysCrit [2/7]): name AND value AND unit token must all
    # appear - a bare value substring ('5' matches anything) does not count.
    def row_pass(row):
        if row["test"].lower() not in low:
            return False
        if not re.search(rf"(?<![\d.]){re.escape(str(row['value']).lower())}(?![\d.])", low):
            return False
        unit = str(row.get("unit") or "").lower()
        return not unit or unit in low

    strict = sum(1 for row in truth if row_pass(row))
    return {
        "ms": round(ms),
        "names_found": f"{names_found}/{len(truth)}",
        "values_found": f"{values_found}/{len(truth)}",
        "rows_strict": f"{strict}/{len(truth)}",
        "font": font_name,
        "sample": text[:300],
    }


def machine_block():
    import importlib.metadata
    import os
    import platform
    import sys

    def ver(name):
        try:
            return importlib.metadata.version(name)
        except importlib.metadata.PackageNotFoundError:
            return "unknown"

    return {
        "platform": platform.platform(),
        "python": sys.version.split()[0],
        "cpu_count": os.cpu_count(),
        "packages": {
            name: ver(name)
            for name in ("faster-whisper", "ctranslate2", "rapidocr-onnxruntime", "onnxruntime", "piper-tts", "pillow", "numpy")
        },
    }


def main():
    out = {"machine": machine_block(), "stt_tts": bench_stt_tts(), "ocr_rapidocr": bench_ocr()}
    dest = CACHE / "ml-bench-results.json"
    dest.write_text(json.dumps(out, ensure_ascii=False, indent=2), encoding="utf-8")
    print("results written to", dest)
    print(json.dumps(out, ensure_ascii=True, indent=2)[:4000])


if __name__ == "__main__":
    main()
