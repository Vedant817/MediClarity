"""Extract first 15 rows of FLEURS test parquets to wav+transcript JSON.

Committed recipe for tests/benchmarks/benchmark-voice-wer.mjs clips.
Download first (test splits from the datasets-server parquet list):
  en_us: https://huggingface.co/datasets/google/fleurs/resolve/refs%2Fconvert%2Fparquet/en_us/test/0000.parquet
  hi_in: https://huggingface.co/datasets/google/fleurs/resolve/refs%2Fconvert%2Fparquet/hi_in/test/0000.parquet
into %TEMP%/opencode/fleurs-cache/{en_us,hi_in}-test.parquet, then:
  uvx --with pyarrow python scripts/benchmarks/fleurs_extract.py
"""
import json
import sys
from pathlib import Path

import pyarrow.parquet as pq

import tempfile
CACHE = Path(tempfile.gettempdir()) / "opencode" / "fleurs-cache"
OUT = CACHE / "clips"
OUT.mkdir(parents=True, exist_ok=True)
LIMIT = 15

for lang in ("en_us", "hi_in"):
    path = CACHE / f"{lang}-test.parquet"
    table = pq.read_table(path)
    print(lang, "rows:", table.num_rows, "cols:", table.column_names)
    rows = table.slice(0, LIMIT).to_pylist()
    meta = []
    for i, row in enumerate(rows):
        audio = row.get("audio") or {}
        data = audio.get("bytes") if isinstance(audio, dict) else None
        if not data:
            print(lang, i, "NO AUDIO BYTES, keys:", list(row.keys()))
            continue
        wav_path = OUT / f"{lang}-{i:02d}.wav"
        wav_path.write_bytes(data)
        meta.append({"file": wav_path.name, "transcript": row.get("transcription", "")})
    (OUT / f"{lang}.json").write_text(json.dumps(meta, indent=2, ensure_ascii=False), encoding="utf-8")
    print(lang, "extracted", len(meta))
