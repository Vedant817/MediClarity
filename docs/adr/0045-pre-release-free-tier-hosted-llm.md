# ADR-0045: Double-gated pre-release hosted LLM mode with egress PII scrubbing

- **Status:** Accepted (time-boxed pre-release option; N7 default unchanged)
- **Date:** 2026-12-28
- **Refs:** Playbook §1 N7, §1 N10, HA-016, ADR-0021, ADR-0035, ADR-0040

## Context

Live production (`my-mediclarity.vercel.app` and `mediclarity.vedant31.tech`) returned HTTP `500` on every dynamic route (`/api/health`, `/api/status`, `/login`, `/signup`, `/sample`) because the Vercel environment carried `AI_PROVIDER=groq`, which `assertProductionReady()` and `getLLM()` refused unconditionally. Meanwhile:

- The developer machine (`RTX 4050`, 6 GB VRAM) must not run local Ollama models (ADR-0021).
- Self-hosted India-region GPU inference (`gateway`/`vllm`) requires cloud GPU spend (`HA-016`), whereas the founder explicitly requested ₹0 free-tier pre-release operation for limited early-access testing.

## Decision

1. **Keep N7 fail-closed by default:** `AI_PROVIDER=groq` in production continues to fail boot and throw in `getLLM()` — even when `ALLOW_HOSTED_PHI_LLM=true` is set alone.
2. **Add an explicit second opt-in key:** `PRE_RELEASE_ALLOW_HOSTED_LLM=true`. Only when **both** `ALLOW_HOSTED_PHI_LLM=true` and `PRE_RELEASE_ALLOW_HOSTED_LLM=true` are set alongside `GROQ_API_KEY` may a pre-release deployment serve `AI_PROVIDER=groq`.
3. **Automatic egress PII scrubbing:** Every prompt sent through `ChatGroq` passes through `scrubForExternalApi(..., { redactDates: false })` (`src/server/security/egress-guard.ts`), blocking accidental secrets and replacing emails, ABHA IDs, Verhoeff-valid Aadhaar numbers, PANs, and Indian phone/landline numbers with ephemeral in-memory placeholders before leaving the server. Placeholders are restored strictly in memory on the response; dates remain intact so lab trends and appointment scheduling work accurately.
4. **Loud boot warning & expiry:** Boot logs emit a single warning naming `HA-016`. This mode is explicitly **not** approved for regulated production PHI, HIPAA, or DPDP commercial launch; migrate to self-hosted `AI_PROVIDER=gateway` (India-region vLLM/LiteLLM) before GA.

## Alternatives considered

- **Remove the production Groq refusal unconditionally:** Rejected — silently weakens N7 with zero operator opt-in and zero PII scrubbing.
- **Keep refusing unconditionally with no pre-release path:** Rejected — leaves ₹0 serverless early-access deployments unable to boot on Vercel without purchasing GPU infrastructure first.
- **Run Ollama on the founder's laptop:** Rejected — violates ADR-0021 and leaves serverless deployments broken.

## Consequences

- Default deployments and all existing N7 tests remain unchanged.
- Operators consciously enabling early access on free-tier Groq set both flags explicitly in the deployment secret store and disclose the transitional processor in `/privacy` and `DATA_FLOW_POLICY.md`.
- Note: direct identifiers are scrubbed, but free-text clinical lab values/symptoms still leave the box in pre-release Groq mode. Do **not** onboard regulated patient cohorts until `HA-016` moves LLM inference onto self-hosted infrastructure.
