# MediClarity Lab API Pilot Kit

> **Status: DRAFT — pre-commercialization kit.** Do **not** send externally until legal counsel approves the DPA/SLA (`HA-008` / `HA-021`) and founder fills all `[TBD]` placeholders.

## 1. What Is Included in a Lab Pilot

- **Sandbox environment:** synthetic, de-identified test reports only (never upload real patient documents during sandbox evaluation).
- **Scoped sandbox API key:** prefix format `mc_sandbox_...` (server-issued; hashed at rest; revocable anytime in Settings → API Keys). Never commit keys to git or paste them into chat/tickets.
- **Endpoints:** `POST /api/v1/structure`, `POST /api/v1/jobs`, `GET /api/v1/jobs/{id}`, `GET /api/v1/openapi.json` (validated via `scripts/agent/openapi-check.mjs`).
- **SDKs (local packages, pre-publish):** `sdks/ts/` (`@mediclarity/sdk`) and `sdks/python/` (`mediclarity-sdk`).
- **Interoperability:** HL7 FHIR R4 `Observation` / `DiagnosticReport` `Bundle` builder (`src/lib/interop/fhir-bundle.ts`) and HL7 v2.x `ORU^R01` parser (`src/lib/interop/hl7-oru.ts`).
- **Signed outbound webhooks:** `X-MediClarity-Signature: sha256=<hex>` over `<timestamp>.<rawBody>`, replay-window bounded to `±300s`.

## 2. Pre-Pilot Checklist (Gate Before Any Real PHI)

| Gate                                                                         | Owner                                         | Status               |
| ---------------------------------------------------------------------------- | --------------------------------------------- | -------------------- |
| Signed Data Processing Agreement (DPA)                                       | Founder + Legal counsel (`HA-008` / `HA-021`) | `[TBD — NOT SIGNED]` |
| Signed Master Service Agreement / SLA (from `SLA_DRAFT.md`)                  | Founder + Legal counsel                       | `[TBD — NOT SIGNED]` |
| Production India-region self-hosted inference & S3 storage active            | Ops (`HA-012`, `HA-016`)                      | `[PENDING]`          |
| Dedicated pilot org created (`kind: "lab"`, `region: "IN"`)                  | Ops                                           | `[PENDING]`          |
| Webhook HTTPS endpoint registered and verified (no private/loopback targets) | Pilot Lab IT                                  | `[PENDING]`          |
| Custom branding/domain TXT record verified (if white-label enabled)          | Pilot Lab IT                                  | `[OPTIONAL]`         |

## 3. Pilot Success Criteria (Measured Jointly)

- **Value accuracy:** exact value/unit match against lab's ground-truth export on a consented/synthetic evaluation pack (sample size & threshold agreed in writing before pilot start).
- **Zero invented data:** `invented_reference_range = 0` and `invented_loinc = 0` (fail-closed N2/N3 checks).
- **Latency & reliability:** measured p50/p95 sync & async completion time vs proposed targets in `docs/ops/SLO.md`.
- **Webhook integrity:** 100% of callbacks verify cleanly with `verifyWebhookSignature` / `verify_webhook_signature`.

## 4. Pricing & Commercial Terms

Pilot pricing, volume tiers, overages, GST invoicing, and renewal terms: **`[TBD by founder — HA-010 / HA-016]`**. Do not quote unapproved rates.

## 5. Non-Diagnostic Notice

MediClarity is health-information structuring software. It does **not** diagnose, prescribe, dose, or triage patients. Every patient-facing output must retain the information-only disclaimer (`src/lib/disclaimers.ts`).
