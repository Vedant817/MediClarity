# ADR-0019: Local LLM default - qwen2.5:7b via Ollama

- Status: Accepted
- Date: 2026-12-12
- Phase/Task: P3 inference (Goal 3/7 suite 1 model adoption)

## Context

Gap B made self-hosted inference the PHI default. Measured on the frozen
dev golden set (7 reports/55 rows, identical harness `bench:ollama` /
`bench:models`):

| Model                                    | Pinned   | Exact-count | Rows     | ms/report |
| ---------------------------------------- | -------- | ----------- | -------- | --------- |
| hosted openai/gpt-oss-120b (opt-in only) | 23/23    | 7/7         | 55/55    | 9,100     |
| hosted openai/gpt-oss-20b (opt-in only)  | 23/23    | 7/7         | 55/55    | ~17,600   |
| local qwen2.5:7b (Ollama CPU)            | 22–23/23 | 5–6/7       | 53–54/55 | ~28,000   |
| local qwen2.5:14b (Ollama CPU, 1 report) | 1/1      | 1/1         | 4/4      | 454,163   |

On the held-out born-digital subset (40 reports) the local 7B scored
P 0.958 / R 0.450 / F1 0.613 with 3 invented rows + 3 invented ranges —
extraction recall through flattened pdf.js text is the weak stage, not
model choice between 7B/14B at feasible latency.

## Decision

**qwen2.5:7b via local Ollama is the default extraction model**
(`OLLAMA_MODEL` default in code and `.env.example`). It is the only
measured local model that is both accurate-enough (22–23/23 pinned,
0 failures) and latency-feasible on a 16 GB CPU box (~29 s/report).
Hosted gpt-oss models remain available only behind the synthetic/
staging opt-in (gap B gate) for benchmark comparison. The 14B is
rejected as default on this hardware (454 s/report); revisit if the
deployment box gains GPU headroom.

## Alternatives considered

1. Default to qwen2.5:14b — why not: 15× slower here (454 s vs 29 s
   per report) for +0–1 pinned names; violates the p95 spirit and
   would stall ingest on CPU-only deployments.
2. Default to hosted gpt-oss-120b — why not: PHI egress; gap B closed
   this door deliberately. It remains the accuracy ceiling reference
   in benchmarks only.
3. Wait for a better local model — why not: the 7B is measured and
   adequate as a default; Goal 4/3-7 suites re-run this comparison
   on the 200-report held-out set before any change.

## Trade-offs

Local CPU latency (~29 s/report extraction) vs hosted (~9 s): the wedge
accepts async ingest latency for PHI locality. Accuracy delta vs hosted
ceiling is 0–1 pinned names on dev; held-out recall is dominated by
text-layout flattening (pipeline issue tracked in BENCHMARKS), not by
7B-vs-14B choice.

## Reversibility

One env var (`OLLAMA_MODEL`) plus this record; no code or data lock-in.

## Follow-ups

- Re-run this comparison on the full held-out set with the OCR/VLM
  text stages (Goal 4) before changing the default.
- Extraction recall on flattened text: positional text reconstruction
  from pdf.js items is the measured next lever (BENCHMARKS).
