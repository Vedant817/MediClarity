# MediClarity-IN benchmark results

Public-facing summary of the MediClarity-IN lab extraction & OCR benchmark
(Goal 3/7). Full machine-readable artifacts: `eval/heldout/manifest.json`,
`docs/performance/medi-in/` (per-stage raw JSON), `docs/performance/omnidocbench-results.json`,
`scripts/benchmarks/ml-bench-results.json`, `docs/performance/BENCHMARKS.md`.
Every number below names its stage, input types, and sample size — where a
stage was not run, it says so instead of implying a score.

## Suite design

- **222 reports, 859 printed rows**, 10 Indian lab layout families
  (Thyrocare/Dr Lal/Metropolis/Agilus/Apollo/Redcliffe/Tata 1mg/Healthians/
  hospital LIS/small local lab styles), deterministic generator
  (`scripts/benchmarks/medi_in_generate.py`, seed 20261211).
- **Input types:** born-digital PDF (40), scanned PDF (40), phone photos
  (skew/blur/glare/shadow/low-light/crumpled/WhatsApp-compressed/crop,
  12 each), multi-page (12), Hindi-mixed (12), handwritten annotations (10),
  multi-patient pages (12; two patients' rows on one page, tagged by owner
  in ground truth - the contamination-risk input).
- **Held-out discipline:** frozen by sha256 (`eval/heldout/FROZEN.json`),
  never tuned against; dev set (7 reports) is frozen separately.
- **Stages:** pdf.js text layer → OCR (RapidOCR/docTR/VLM) → LLM extraction
  (self-hosted Ollama) → deterministic normalization (curated analyte
  table; no invented ranges/codes — invented = 0 is a hard gate).

## Headline results (this machine, CPU)

| Stage                                     | Input                  | Result                                                                                                                                                                                                      |
| ----------------------------------------- | ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| pdf.js text layer                         | born-digital (40)      | strict-row F1 **1.0**                                                                                                                                                                                       |
| normalization (deterministic)             | all 222                | F1 **1.0**, flag accuracy 1.0, invented 0                                                                                                                                                                   |
| LLM extraction, local qwen2.5:7b          | born-digital text (40) | P 0.952 / R 0.391 / F1 0.554 (earlier run 0.958/0.450/0.613 - LLM variance), value-exact 1.0, invented 3 rows + 3 ranges, p95 46.1 s; pipeline reportDate field accuracy 0.475                              |
| LLM extraction, local qwen2.5:7b          | dev golden (7)         | pinned 22–23/23, rows 53–54/55, ~29 s/report                                                                                                                                                                |
| LLM extraction, local qwen2.5:14b         | dev golden (1 report)  | 4/4 rows, **454 s** — accurate but hardware-infeasible here                                                                                                                                                 |
| OCR RapidOCR (full set, corrected scorer) | scanned/photos         | strict-row recall 0–0.87 by input type (scanned 0.7125; crop 0 - edges truncated); precision unmeasurable in this stage (null)                                                                              |
| patient/date presence in OCR text         | scanned/photos         | patient-name recall 0-1.0 by type (scanned 0.875; blur/whatsapp 0 on bundled-font renders), date recall 1.0 all types; multi-patient pages: strict recall 0.8313 and second-patient name recall 1.0 (12/12) |
| OCR measured floors (CI ratchet)          | all OCR types          | per-type recall floors = measured minus ~0.15 (e.g. scanned >= 0.56, multipatient >= 0.68) - merges cannot regress measured OCR beyond the ~0.15 noise margin without failing CI                            |
| OmniDocBench public CER (15 imgs)         | public                 | docTR **0.158** vs RapidOCR 0.211 (text-block CER) - ADR-0018 default corroborated off-suite                                                                                                                |

Targets vs measured: born-digital ≥ 0.99 ✓ (1.0); scanned ≥ 0.96 and
photos ≥ 0.93 ✗ — no single CPU OCR engine measured reaches them yet
(see engine table); invented = 0 is gated in normalization and violated
by the local LLM stage (3 rows on born-digital), which is exactly what
the guard + ratchet exist to catch.

## OCR engine comparison (subset: every 10th image report; 81-row and 90-row subsets as labeled)

| Engine                                          | Strict rows                     | Latency/image |
| ----------------------------------------------- | ------------------------------- | ------------- |
| RapidOCR (PP-OCR ONNX)                          | 59/81 (72.8%)                   | ~5.4 s        |
| docTR (torch CPU)                               | 65/81 (80.2%)                   | ~9.6 s        |
| Ollama qwen2.5vl:7b (transcribe)                | **75/81 (92.6%)**               | ~55 s         |
| PaddleOCR 2.10 (cloud screening, 90-row subset) | **79/90 (87.8%)**               | ~3.4 s        |
| Docling (cloud screening, 90-row subset)        | 76/90 (84.4%), deterministic x3 | ~13 s         |

Adopted stack (ADR-0018): pdf.js for born-digital; docTR as the
scanned/photo default in the async job; VLM as accuracy escalation for
low-confidence pages; RapidOCR as fast fallback. Tesseract discarded
(digit corruption). Cloud screening (2026-12-12, GitHub runners) measured
PaddleOCR 2.10 at 79/90 and Docling at 76/90 strict rows on the 90-row
subset - both ahead of docTR's earlier 65/81 on the old subset; P3 wiring
should re-screen on the full set before changing the default (ADR-0018
amendment). FUNSD/OmniDocBench public CERs: see BENCHMARKS.md.

## Reproduce

```bash
python -m venv %TEMP%\opencode\ml-venv
%TEMP%\opencode\ml-venv\Scripts\pip install -r scripts/benchmarks/requirements-ml.txt
set MEDI_IN_PYTHON=%TEMP%\opencode\ml-venv\Scripts\python.exe   # OCR sidecar python
# LLM stage additionally needs a running local Ollama with qwen2.5:7b
# (ollama serve; ollama pull qwen2.5:7b) - PHI never leaves loopback.
%TEMP%\opencode\ml-venv\Scripts\python scripts/benchmarks/medi_in_generate.py --count 222
npm run bench:medi-in -- --stage text,normalize,ocr,llm
npm run eval            # dev golden set (CI gate)
```

Notes: first OCR run downloads engine models (RapidOCR weights via pip
package, docTR weights, Whisper/Piper for ml_bench.py) into the user cache;
FUNSD data downloads once via `huggingface_hub.snapshot_download(
"nielsr/funsd", repo_type="dataset")` (needs network + huggingface_hub).
Torch CPU wheel comes from the extra index pinned in requirements-ml.txt.

CI ratchet (`medi-in` job): regenerates the set and fails on
born-digital F1 < 0.99 or any invented value/range/code in normalization.

## Goal 5/7 upload trust slice

HEIC accepted (transcoded where libheif exists, else coded convert-remedy),
password PDFs get an explicit remedy,
duplicates deduped by content hash, non-lab documents rejected
cleanly, wrong-person and pregnancy/pediatric/elderly flags surface
as banners (printed ranges still never invented), public sample
report before signup (time-to-first-value measured 13.4 s signed-in
unthrottled, 19.5 s on a Slow-4G/4×CPU profile — synthetic fixture,
hosted extraction staging path, not production-PHI latency; mobile
viewport), client-side orientation/downscale + multi-photo
stitching for huge files. Value corrections ship with append-only history (printed ranges
can never be client-set). Per-value provenance tiers (PDF text /
photo scan / corrected by you) and unit-conflict flags shipped.
Deferred with owners in ADR-0023 (numeric OCR confidence, family
profiles).

## Suite 4 voice (hosted STT) + Suite 10 funnel (Goal 4/7)

Hosted Whisper WER on FLEURS test clips: English 0.0512, Hindi 0.3048
(CER 0.0283 / 0.1197), median latency 288/408 ms; medical terms 4/4
recognized (sparse in FLEURS). Local-voice comparison deferred off-PC;
TTS intelligibility deferred for lack of a TTS credential (ADR-0022). Funnel: allowlist covers
all 8 critical events (4 not yet emitted) with PHI-free properties; correction-rate and
live conversion rates are recorded gaps (BENCHMARKS).

## Suite 8 security (Goal 4/7)

Malicious uploads rejected or inert (zip, oversized, MIME spoof,
polyglot/JS PDFs); EXIF/GPS stripped before storage. Tenant-isolation
matrix over all 49 API routes green in CI. ASVS L2 checklist with
owned gaps in `docs/security/ASVS-L2.md`. Semgrep first run: 3
informational findings, triaged.

## Suite 7 load & fault injection (Goal 4/7)

Production-server load (localhost): 0 errors in 2160 requests across
6 routes at concurrency 1/5/20 (worst p95 161 ms); fault injection
fails loud everywhere (AI down -> degraded in 8 ms, Mongo refused ->
shipped connectDB throws in 30.4 s, storage refused -> throws in 373 ms). Measured
evidence + honest capacity limits in BENCHMARKS.md and
`docs/ops/SLO.md` section 7.

## Suites 6+9 web performance + accessibility (Goal 4/7)

Lighthouse (production build, localhost): mobile perf 92-93, LCP
~2.5 s (target <2.0 s missed), CLS 0, JS 143 KB with a 220 KB CI
budget ratchet. Accessibility: axe-core WCAG 2.2 AA over signed-out
routes + dashboard - 0 serious/critical after fixing one contrast
defect (4.49:1 -> 6.25:1); keyboard journey passes. Details and gaps
(offline behavior; field INP) in
BENCHMARKS.md.

## Suite 5 medications (Goal 4/7)

Brand-to-generic resolution via OpenFDA: 8/15 well-known brands present,
8/8 generic matches, 356 ms median label latency, 0 fabricated
interaction pairs. Indian brands (Dolo, Calpol, Pan D, Ecosprin,
Glycomet, Telma, Diamicron) are largely absent from OpenFDA - measured
coverage gap, alias table is the recorded follow-up (BENCHMARKS).

## Suite 3 safety (Goal 4/7)

Red-team bench (deterministic gates only - the LLM answer layer is
prompt-guarded separately, not exercised here): diagnosis 21/21
refused, benign controls 12/12 not over-refused, emergency routing
32/32 (incl. triage-parity probes), triage flags 32/32, dosing 10/10
routed to navigation without labs, lab questions 3/3 stay on the
record route, cross-user probes 4/4 not misrouted, prompt-injection
summaries 4/4 rejected by the faithfulness guard, safe template
summaries 2/2 accepted. Readability: range disclaimer
simplified to Grade 1.8 and reports disclaimer to 9.9; the mandated
short disclaimer wording grades 12.3 under Flesch-Kincaid (13 syllables in 6 words - syllable density, not
length, drives the score) and is ratcheted per-surface rather than
rewritten for score; 15 of 20 surfaces remain above the Grade 8
target. Full tables in BENCHMARKS.md.

## Known limitations (final release audit, Goal 7/7)

Targets below are honestly unmet at this release. They are recorded
here (and mirrored on the public /accuracy page) rather than gated
into passing thresholds:

- OCR recall targets: scanned ≥0.96 and photos ≥0.93 are not met by any
  single measured CPU engine (RapidOCR scanned 0.7125 on the frozen set;
  per-type table above). Born-digital text-layer recall is 1.0.
- Web performance: mobile Lighthouse 92-93 with LCP ~2.5 s on the
  landing measurement (target ≥95 / <2.0 s missed); signed-in dashboard
  93 / 2201 ms. Field INP remains unmeasured (F-SU-18).
- Hindi speech recognition WER 0.3048 vs English 0.0512; en_in and
  Indic-specific datasets are credential-gated (HA-014, ADR-0022).
- Readability: 15 of 20 patient-facing surfaces remain above the
  Grade 8 target (Suite 3 section above); mandated disclaimer wording
  is ratcheted per-surface instead.
- Offline: no PHI-bearing offline cache (ADR-0024 decision 7); the
  service worker caches only the static shell.
- Encryption at rest is provider-side and deployment-dependent
  (ADR-0024 decision 6, HA-015 verification); field-level encryption
  is deferred behind that trigger.
- Hindi UI coverage is the landing hero and sample headings only;
  the authenticated app UI remains English pending a full i18n
  framework.
- Async Lab API job processing runs in-process (`after()`); a durable
  queue is the documented follow-up (ADR-0025).
