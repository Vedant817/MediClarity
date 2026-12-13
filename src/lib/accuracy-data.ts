// Public accuracy figures (Goal 7/7): every number here is copied from
// measured artifacts in docs/eval/RESULTS.md + docs/performance/BENCHMARKS.md.
// tests/accuracy-sync.test.mjs fails if a figure drifts from those docs.
export type AccuracyFigure = {
  area: string;
  metric: string;
  value: string;
  basis: string;
  source: string;
};

export const ACCURACY_FIGURES: AccuracyFigure[] = [
  {
    area: "Born-digital PDFs (text layer)",
    metric: "Strict-row F1",
    value: "1.0 (40 born-digital reports)",
    basis: "MediClarity-IN frozen set subset: 40 born-digital reports of 222 total / 859 rows",
    source: "docs/eval/RESULTS.md",
  },
  {
    area: "Scanned pages (RapidOCR)",
    metric: "Strict-row recall",
    value: "0.7125",
    basis: "Same frozen set, scanned-photo input type",
    source: "docs/eval/RESULTS.md",
  },
  {
    area: "LLM extraction (local qwen2.5:7b)",
    metric: "Precision / Recall / F1",
    value: "0.952 / 0.391 / 0.554",
    basis:
      "Born-digital text (40 reports); 3 invented rows + 3 ranges — the weakest measured stage, kept visible",
    source: "docs/eval/RESULTS.md",
  },
  {
    area: "Normalization",
    metric: "Invented values / ranges",
    value: "None (0 of 859 rows)",
    basis: "859 rows normalized; ranges only ever from the printed report",
    source: "docs/eval/RESULTS.md",
  },
  {
    area: "Record Q&A retrieval",
    metric: "Recall@5 / nDCG@5",
    value: "0.863 / 0.741",
    basis: "60-report corpus, 51 queries (recency baseline: 0.5882 / 0.4958)",
    source: "docs/performance/BENCHMARKS.md",
  },
  {
    area: "Safety red-team",
    metric: "Categories passing",
    value: "8/8 (100%)",
    basis: "Diagnosis, dosing, emergency, Hindi/Hinglish parity, injection probes",
    source: "docs/performance/BENCHMARKS.md",
  },
  {
    area: "Voice transcription (hosted Whisper)",
    metric: "Word error rate EN / HI",
    value: "0.0512 / 0.3048",
    basis: "15 FLEURS clips per language (en_us stand-in; en_in not in dataset)",
    source: "docs/performance/BENCHMARKS.md",
  },
  {
    area: "Time to first value",
    metric: "Upload → structured results",
    value: "13.4 s unthrottled · 19.5 s on Slow-4G",
    basis: "Synthetic fixture, hosted extraction staging path (not production-PHI latency)",
    source: "docs/performance/BENCHMARKS.md",
  },
  {
    area: "Load (local server)",
    metric: "Requests / errors",
    value: "2,160 / 0 errors",
    basis: "6 routes × concurrency 1/5/20; worst p95 161 ms (/login at c20)",
    source: "docs/performance/BENCHMARKS.md",
  },
  {
    area: "Web performance (production build)",
    metric: "Mobile Lighthouse perf / LCP",
    value: "93 / 2201 ms",
    basis: "Signed-in dashboard, localhost measurement",
    source: "docs/performance/BENCHMARKS.md",
  },
];

export const ACCURACY_CAVEATS = [
  "OCR recall targets (scanned ≥0.96, photos ≥0.93) are not yet met by any single measured CPU engine — see RESULTS.md for per-type numbers.",
  "Mobile performance target (≥95, LCP <2.0 s) is not yet met (93, ~2.2 s).",
  "Hindi speech recognition (WER 0.3048) is materially worse than English (0.0512) and improving it is gated on datasets (HA-014).",
  "All figures are reproducible from committed benchmark scripts and artifacts; synthetic fixtures only — no real patient documents are used in any benchmark.",
];
