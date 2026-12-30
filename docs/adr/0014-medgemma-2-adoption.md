# ADR-0014: What to take from MedGemma 2 and its ecosystem

- Status: accepted
- Date: 2026-12-10
- Task: P6 (product expansion), informed by Google's MedGemma 2 release

## Context

Google released MedGemma 2 on 2026-12-03/04: open-weight medical models built
on Gemma 4 in two sizes (a 26B mixture-of-experts for servers and an E4B for
edge/offline devices), adding native medical tool calling and grounding on top
of the earlier question-answering models. The ecosystem around it (Google AI
Edge on-device RAG, community agents, Kaggle Impact Challenge entries) shows
what developers build with it.

Sources checked (2026-12-10):

- Google Research announcement:
  <https://research.google/blog/introducing-medgemma-2-our-most-capable-open-model-for-health-ai-developers/>
- Google AI Edge post (on-device, offline RAG over local reference documents):
  <https://developers.googleblog.com/bringing-health-ai-to-the-edge-with-medgemma-2/>
- License summary and HAI-DEF terms:
  <https://medgemma2.com/license> and <https://github.com/Google-Health/medgemma>

Licensing: the model weights are under Google's Health AI Developer
Foundations (HAI-DEF) Terms of Use, not an OSI license; the repository's
source code is Apache-2.0. HAI-DEF permits commercial use including hosted
services with conditions (pass on the use restrictions, attribute, no
prohibited uses). Nothing from the models is copied into this repository.

## Decisions

1. **Adopt the "calculate clinical scores" idea as deterministic derived
   values** (`src/lib/derived-values.ts`): non-HDL cholesterol, anion gap,
   albumin-corrected calcium and estimated average glucose, each from one
   report's own rows, in the units the published formula is defined in, with
   the formula and its source shown, labelled as calculated. They carry no
   range, no flag and no interpretation, so N1 and N2 still hold. If an input
   is missing, in another unit, or appears twice with different values, the
   value is refused with a reason instead of being guessed.
2. **Document MedGemma 2 as an optional self-hosted model profile, not a
   dependency.** The existing `AI_PROVIDER=ollama` path can point at a local
   MedGemma build (`OLLAMA_MODEL`), which keeps PHI on the operator's machine,
   matching the target architecture's self-hosted inference goal. No weights,
   SDK or runtime are added here, and nothing claims it runs in CI.
3. **Keep the deterministic safety gate in front of the model.** MedGemma's
   tool calling is interesting, but MediClarity already decides deterministically
   what a chat may see (`chat-safety`, `record-chat`, `record-retrieval`). An
   autonomous model-driven tool loop over a patient's record would widen the
   safety surface without evidence, so it is not adopted.
4. **Reject diagnostic uses of the examples.** Many ecosystem demos classify
   disease from images or text. MediClarity explains documents and tracks
   values; it does not diagnose (N1), regardless of the model's capability.
5. **Take ideas, not assets.** No MedGemma weights, prompts, code or datasets
   are copied. If the models are ever hosted by us, HAI-DEF obligations apply
   and need a legal review first (see HA-008's regulatory track).

## Ideas evaluated after the first pass

| Idea                                                                      | Decision                                                                                            | Reason                                                                                                                                                                          |
| ------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Local retrieval over the user's own documents (the on-device RAG pattern) | **Adopted** as a deterministic BM25 index exposed through the `search_record` record tool           | Pure, bounded, no embedding service; supplements the deliberate "unspecified -> most recent" default instead of changing it                                                     |
| Typed record tools                                                        | **Adopted** (`record-tools.ts`): latest value, change, count, next appointment, medications, search | Selection stays deterministic; the model never chooses a tool                                                                                                                   |
| Extending the tools to the scheduler path                                 | **Rejected for now**                                                                                | The scheduler already receives typed, bounded slots/providers context and its write path is a validated server action, so a tool layer would duplicate it and widen the surface |
| Extending the tools to the trends path                                    | **Rejected for now**                                                                                | The tools already answer latest/compare from the same series data, and the chat has no chart renderer, so there is nothing a trends tool could add                              |
| Autonomous model-driven tool loops                                        | **Rejected**                                                                                        | The model would decide what of a patient's record to read; the deterministic gate is the safety property                                                                        |
| Diagnostic or imaging classification from the examples                    | **Rejected**                                                                                        | N1: the product never diagnoses, regardless of the model                                                                                                                        |
| Copying MedGemma weights, prompts or datasets                             | **Rejected**                                                                                        | HAI-DEF terms; ideas only, attributed                                                                                                                                           |

## Consequences

- The app gains useful derived numbers that work offline, deterministically,
  with no model and no cost, and they are unit-tested against published
  formulas.
- MedGemma remains a documented deployment option for operators who want a
  medical-specialized local model; the PHI allowlist and safety gates are
  unchanged.
- The interesting-but-risky ideas (model-driven tools, imaging interpretation)
  are explicitly deferred or rejected rather than half-built.
