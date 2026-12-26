# GPU hosting options (T3.4)

Scope: where the self-hosted inference tier (`vllm` / `ocr-docling` profiles
in `deploy/compose/docker-compose.yml`, `deploy/k8s/vllm-deployment.yaml`)
can run. MediClarity processes health documents, so **data residency is a
hard constraint, not a preference**: PHI-adjacent inference belongs in
India-region infrastructure under a signed data-processing arrangement.
Nothing in this document authorises spending — see the price rule below.

## Price rule (HA-016)

Every price in this document is written as:

> **TBD (verify vendor pricing page before spend; HA-016)**

No hourly/monthly figure is quoted anywhere here, deliberately: GPU prices
change frequently, are region/quota dependent, and a fabricated number in a
runbook becomes a budget claim. Before any purchase, open the vendor's
pricing page for the exact region + SKU, record the figure and date in the
procurement note, and route it through HA-016 (money decision).

## India-region options (preferred for any PHI workload)

| Provider / region                    | GPU shapes to check                                                                  | Price                                                 | Notes                                                                                                                                                              |
| ------------------------------------ | ------------------------------------------------------------------------------------ | ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| E2E Networks (India data centres)    | L4 / A10-class cards; confirm exact SKUs on their GPU page                           | TBD (verify vendor pricing page before spend; HA-016) | Indian provider; confirm data-centre cities, DPA/sub-processor list, and whether reserved vs on-demand capacity is offered.                                        |
| AWS `ap-south-1` (Mumbai)            | `g5` family (A10G), `g6` family (L4); `p5` discussion only if a model truly needs it | TBD (verify vendor pricing page before spend; HA-016) | Check GPU quota in-region before planning; `g5`/`g6` are the realistic inference shapes. Keep S3/Mongo in-region too.                                              |
| Microsoft Azure Central India (Pune) | NC-family SKUs with NVIDIA inference cards (confirm current L4/A10-class offerings)  | TBD (verify vendor pricing page before spend; HA-016) | Confirm SKU availability/quota in Central India specifically — availability elsewhere does not imply availability there.                                           |
| Google Cloud `asia-south1` (Mumbai)  | N1/G2 shapes with L4-class cards (confirm current SKUs)                              | TBD (verify vendor pricing page before spend; HA-016) | Confirm GPU quota and that the chosen zone offers the card; model weights should be cached in-region (vLLM egress to model hubs is denied by our NetworkPolicies). |

Selection checklist for the India choice: (1) region pinned in writing,
(2) DPA + sub-processor list reviewed, (3) GPU quota confirmed before any
other setup, (4) egress to public model registries decided explicitly
(pre-pull weights in-region is the default in our manifests), (5) cost
approved under HA-016 with the vendor-page figure recorded.

## Non-India options (development / synthetic data ONLY)

| Provider           | Typical use here                                                                                | Price                                                 | Hard rule                                                                    |
| ------------------ | ----------------------------------------------------------------------------------------------- | ----------------------------------------------------- | ---------------------------------------------------------------------------- |
| RunPod             | Burst dev benchmarks, eval runs on synthetic corpora                                            | TBD (verify vendor pricing page before spend; HA-016) | **No PHI, no real reports, no production traffic — ever.**                   |
| Vast.ai            | Same as above; spot/marketplace capacity                                                        | TBD (verify vendor pricing page before spend; HA-016) | Same. Host hardware/operator varies — synthetic data only.                   |
| Hetzner GPU        | Dev/eval if a stored-capacity shape fits                                                        | TBD (verify vendor pricing page before spend; HA-016) | Same. Not the India-residency answer for PHI.                                |
| Lambda (GPU cloud) | Reserved/on-demand inference shapes for dev or, only with a residency review, future evaluation | TBD (verify vendor pricing page before spend; HA-016) | Treat as non-India unless the contracted region proves otherwise in writing. |

If a non-India host is used for anything beyond synthetic dev work, that is
a new residency decision requiring explicit human approval — it is not
covered by this document.

## GPU classes vs model sizes

Card reference points (vendor-published memory; verify at procurement):

- **NVIDIA L4 — 24 GB.** Inference-optimised, low power. The default
  single-card target for 7–14B-class models in FP16 and up to ~32B in
  4-bit quantization (tight KV-cache headroom; see below).
- **NVIDIA A10G — 24 GB.** Previous-generation inference card in the AWS
  `g5` family. Same memory envelope as L4; generally slower per watt.
- **NVIDIA L40S — 48 GB.** The step up when FP16 quality at 14–32B, or a
  long context, matters more than unit cost.
- **NVIDIA A100 (40/80 GB) / H100 (80 GB).** Training-class cards. Justified
  only for large FP16 models, multi-card serving, or heavy concurrent OCR;
  otherwise they are paying for memory-bandwidth headroom the current
  models do not use.

Sizing arithmetic (weights only; add KV cache + runtime overhead on top,
budget ≥20–30% of VRAM for context/activations):

| Model class | FP16 (≈2 bytes/param)            | FP8 (≈1 byte/param)      | AWQ/GPTQ 4-bit (≈0.5 byte/param + scales)        |
| ----------- | -------------------------------- | ------------------------ | ------------------------------------------------ |
| 7–8B        | ~14–16 GB → L4/A10G ✓            | ~7–8 GB → L4/A10G ✓      | ~4–5 GB → L4/A10G ✓ (room for long context)      |
| 14B         | ~28 GB → L40S ✓ (24 GB ✗)        | ~14 GB → L4/A10G ✓       | ~8–9 GB → L4/A10G ✓                              |
| 32B         | ~64 GB → A100/H100 ✗ single L40S | ~32 GB → L40S ✓          | ~18–20 GB → L4/A10G (tight) / L40S ✓ comfortable |
| 70B         | ~140 GB → multi-GPU only         | ~70 GB → A100/H100-class | ~35–40 GB → L40S (tight) / A100 ✓                |

Quantization guidance for this product:

- **FP16** is the quality reference. Use it where the card allows; never
  silently trade it away — any quantization change is a model change and
  must re-run the extraction/summary evals before promotion (see RUNBOOK
  "Model swap").
- **AWQ / GPTQ (4-bit)** is the usual vLLM serving choice on 24 GB cards.
  Expect a small quality delta vs FP16 that only evals can size.
- **FP8** halves FP16 weight memory with typically much smaller quality
  impact than 4-bit, and is attractive on L4/L40S-class hardware that
  supports it natively.
- **Context length is a memory budget item, not a free dial.** Raising
  `--max-model-len` (vLLM) or the Ollama context grows KV cache linearly;
  on a 24 GB card a 4-bit 32B model at long context can OOM where the same
  model at short context fits. Coordinate `--max-model-len` and
  `--gpu-memory-utilization` in `../deploy/env/*.env.example` with the
  card actually provisioned, and load-test before raising either.
- **OCR (Docling)** is comparatively light next to LLM serving; it shares
  the GPU host profile (`ocr`/`gpu`) in compose but should get its own
  memory reservation (see `deploy.resources` in the compose file) so a
  document burst cannot starve inference, or vice versa.

Recommended starting point (to be validated by evals, not assumed): 7–14B
open-weight model, FP16 or AWQ on a single L4/A10G 24 GB India-region card;
escalate to L40S 48 GB only when evals show the larger model or longer
context is required. All of the above remains **TBD (verify vendor pricing
page before spend; HA-016)** until a priced quote is recorded.
