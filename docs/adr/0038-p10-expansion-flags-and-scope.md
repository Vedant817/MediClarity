# ADR-0038: P10 Flagged Expansion Modules and Non-Diagnostic Scope

- **Status:** Accepted (core policy modules only; all flags default `false`)
- **Date:** 2026-12-26
- **Refs:** P10 (`T10.1`, `T10.3`, `T10.4`, `T10.5`, `T10.11`, `T10.14`), Playbook §1 N1/N2/N3/N4/N5/N11, `AGENTS.md`

## Context

Playbook P10 covers expansion features beyond the core lab-document explainer:

- WhatsApp opt-in summary delivery & stop handling (`T10.1`)
- Multilingual translation with numeric/unit preservation (`T10.3`)
- Radiology report text explanation (`T10.4`)
- Prescription text explanation (`T10.5`)
- Descriptive longitudinal trend insights (`T10.11`)
- Insurance claim document structuring (`T10.14`)

Under `AGENTS.md` and §1 Non-Negotiables, expansion features are in scope **only** when built non-diagnostically, behind feature flags defaulting to `false`, with disclaimers, verifier sign-off, and eval coverage. No external vendor credentials, Meta WhatsApp templates, app-store submissions, or live patient traffic are authorized in this repo without human actions (`HA-022`).

## Decision

1. **Pure, default-OFF core modules under `src/lib/expansion/`:**
   - Every feature is registered in `DEFAULT_EXPANSION_FLAGS` with default `false`.
   - Entrypoint functions accept an explicit `enabled` boolean (defaulting to `false`) and throw `ExpansionFeatureDisabledError` when not enabled. No module reads `process.env` directly.
2. **Hard safety invariants enforced in code (not prompts):**
   - **WhatsApp (`whatsapp.ts`):** explicit opt-in required; deterministic opt-out keyword detection (`STOP`, `UNSUBSCRIBE`, `CANCEL`, `END`, `रोकें`, `बंद`); `X-Hub-Signature-256` HMAC-SHA256 constant-time verification; analyte values redacted from summary templates unless `includeValues: true` is explicitly consented; always includes `aiDisclaimer("api")`.
   - **Translation mask (`translation-mask.ts`):** deterministic placeholder replacement protecting numbers, units, reference ranges, LOINC/local codes, and ISO dates before translation; post-translation verification fails closed (`TranslationIntegrityError`) if any token is altered, dropped, or duplicated; appends `ensureDisclaimer(..., "api")`.
   - **Radiology explainer (`radiology-explainer.ts`):** text-only explanation of printed report text (no image diagnosis); preserves verbatim impression text; scans for conservative red-flag imaging phrases (e.g., pneumothorax, acute intracranial hemorrhage, pulmonary embolism, aortic dissection, free air) and emits conservative doctor / emergency `112` copy (N11); rejects diagnostic phrasing patterns; always includes `aiDisclaimer("summary")`.
   - **Prescription explainer (`prescription-explainer.ts`):** refuses dosing, prescribing, dose-change, and medication-stop requests deterministically; preserves printed fields verbatim; represents missing dose/frequency as `"not provided on prescription"` (never inferred); always includes `aiDisclaimer("meds")`.
   - **Trend insights (`trend-insights.ts`):** **descriptive only** (count, min, max, delta, linear slope per day across **same-unit** verified series points); refuses mixed units; explicitly prohibits disease prediction, diagnostic labels, or treatment recommendations; includes `aiDisclaimer("trends")`.
   - **Insurance packet (`insurance-packet.ts`):** structures printed report metadata and billing/lab line items verbatim with source provenance; explicitly sets `coverageDecision: "not_determined"` and never adjudicates medical necessity, eligibility, or reimbursement; includes `aiDisclaimer("packet")`.
3. **No live vendor wiring yet:** external WhatsApp Business API calls, translation APIs, and mobile/wearable ingestion remain gated behind future `HUMAN_ACTIONS.md` entries (`HA-022`), clinical verifier sign-off, and dedicated eval sets before any flag may be turned on in staging or production.

## Consequences

- Safe, testable core contracts exist in the repository without increasing runtime attack surface or violating N1–N11.
- Product/Clinical Verifier retains veto power over turning any flag `true`, particularly for radiology, prescription, and trend copy.
- Enabling any expansion feature in production requires: dedicated ADR/sign-off, DPA/processor review in `DATA_FLOW_POLICY.md`, eval dataset pass, and corresponding `HA-022` completion.
