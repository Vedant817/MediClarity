# ABDM / ABHA Interoperability Research & Integration Plan (T8.6)

> **Status:** Research + Sandbox Adapter Skeleton complete (`src/lib/interop/abdm/`). Live sandbox and production integration remain **BLOCKED-HUMAN** pending sandbox registration and legal/compliance review (HA-018).
>
> **Verification discipline:** This document explicitly separates verified architectural **FACTS** from engineering **ASSUMPTIONS** and **HUMAN_ACTIONS**. No external URLs, regulatory deadlines, certification fees, or live API contract quirks have been fabricated or assumed as verified; items marked **[VERIFY AT REGISTRATION]** must be checked live against the official NHA / ABDM Sandbox portal at onboarding time.

---

## 1. FACTS (Verified ABDM Architecture Building Blocks)

1. **ABHA (Ayushman Bharat Health Account):**
   - A 14-digit unique health identifier issued under India's Ayushman Bharat Digital Mission (ABDM), operated by the National Health Authority (NHA).
   - Paired with a human-readable **PHR Address** (e.g., `<username>@abdm` in production or `<username>@sbx` in sandbox), which routes consent requests to the patient's chosen Consent Manager / PHR application.
   - ABHA creation and verification (Aadhaar OTP, mobile OTP, demographic auth) run through NHA-governed ABDM M1/ABHA APIs.

2. **Core ABDM Roles:**
   - **HIP (Health Information Provider):** Facilities, hospitals, and diagnostic laboratories that hold health records and respond to consent-authorized data requests by pushing encrypted FHIR bundles.
   - **HIU (Health Information User):** Applications or providers that request a patient's health records from HIPs, mediated by a Consent Manager, with explicit patient consent.
   - **Consent Manager (CM):** Mediates consent requests between HIUs and patients, stores signed consent artefacts, and notifies HIPs and HIUs of consent state transitions (`REQUESTED`, `GRANTED`, `DENIED`, `REVOKED`, `EXPIRED`).
   - **PHR App (Personal Health Record Application):** Patient-facing application allowing users to link their ABHA, discover/link care contexts, manage consents, and view longitudinal health records.

3. **Asynchronous Consent & Health Information Exchange Flow:**
   - ABDM APIs are **asynchronous callback-based** (HIP/HIU exposes HTTPS webhook endpoints; Gateway routes requests/responses using `requestId` / `transactionId`).
   - **Consent flow:** HIU initiates consent request -> CM notifies patient -> patient approves in PHR app -> CM notifies HIU with `consentArtefactId` -> HIU fetches signed consent artefact.
   - **Data transfer flow:** HIU generates an ephemeral Curve25519 / ECDH keypair + 32-byte nonce and sends `health-information/cm/request` with `dataPushUrl` -> CM validates consent and forwards to HIP -> HIP encrypts FHIR bundles using Fidelius-style ECDH + HKDF-SHA256 + AES-GCM and POSTs to HIU's `dataPushUrl` -> HIU decrypts in memory and sends acknowledgment (`notify`).

4. **FHIR Profiles (NRCeS — National Resource Centre for EHR Standards):**
   - ABDM health information exchange uses **HL7 FHIR R4** constrained by **NRCeS India profiles**.
   - Laboratory reports map to **`DiagnosticReportRecord`** (a FHIR `Bundle` of type `document` containing `Composition`, `DiagnosticReport`, `Observation`, `Patient`, `Organization`/`Practitioner`, and `Specimen` resources).
   - MediClarity already emits FHIR R4 `Observation` resources with fail-closed LOINC/local coding provenance (`src/lib/fhir.ts`) and validates R4 invariants (`src/lib/fhir-validation.ts`).

5. **Security & Data Localization Principles:**
   - All ABDM health data exchange is end-to-end encrypted in transit over TLS and at payload level (ECDH key exchange between HIP and HIU; the Gateway/CM does not read plaintext clinical payloads).
   - Consent artefacts specify `accessMode` (`VIEW`, `STORE`, `QUERY`, `STREAM`), `dateRange`, and `dataEraseAt` retention boundaries.
   - Under India's Digital Personal Data Protection Act (DPDPA) and ABDM Health Data Management Policy (HDMP), patient health data is sensitive personal data requiring explicit purpose-bound consent, auditability, breach notification readiness, and India-resident hosting/data localization controls **[VERIFY EXACT CLAUSES AT LEGAL REVIEW]**.

---

## 2. ASSUMPTIONS & Items Requiring Live Verification at Registration

The following points are engineering assumptions for the skeleton and **must be verified live** against current NHA Sandbox documentation when HA-018 executes:

1. **API Version & Wire Format `[VERIFY AT REGISTRATION]`:**
   - ABDM has been migrating between Gateway API v0.5/v1.0 and v3 specifications (headers such as `X-CM-ID`, `REQUEST-ID`, `TIMESTAMP`, bearer session token exchange, and endpoint paths). `src/lib/interop/abdm/client.ts` uses v0.5-style path placeholders behind an injectable `AbdmFetch` interface so exact paths/headers can be updated without changing domain logic.
2. **Fidelius Cryptography Exact Parameters `[VERIFY AT REGISTRATION]`:**
   - `src/lib/interop/abdm/crypto.ts` implements Node `crypto` X25519 ECDH + 32-byte nonce XOR salt + HKDF-SHA256 + AES-256-GCM.
   - Whether ABDM's current Fidelius library expects raw 32-byte Curve25519 keys vs X.509 SPKI DER, the exact HKDF `info` string, and whether `iv`/`authTag` are concatenated into `content` vs sent separately **must be verified against official ABDM sandbox test vectors** before live integration.
3. **Callback Signature Verification `[VERIFY AT REGISTRATION]`:**
   - Gateway webhook authentication/JWS signature headers and NHA public key rotation endpoints must be verified against the live sandbox spec. `AbdmAdapter.verifyAndParseCallback` fails closed when no `signatureVerifier` is supplied.
4. **Sandbox Onboarding, Empanelment & Certification `[VERIFY AT REGISTRATION]`:**
   - Exact sandbox application steps (organization registration, clientId/clientSecret issuance, callback URL allowlisting), functional testing / WASA (Web Application Security Audit) / CERT-In empanelled security audit requirements, and NHA production exit criteria/timelines must be verified directly on the NHA ABDM portal.
5. **NRCeS `DiagnosticReportRecord` Profile Validation `[VERIFY AT REGISTRATION]`:**
   - Full `Bundle` / `Composition` / `DiagnosticReport` structure and official NRCeS IG StructureDefinitions should be validated with an HL7 FHIR validator job in CI once profile packages are pinned.

---

## 3. MediClarity's Proposed Role & Integration Plan

### Proposed Role: **HIU first, optional PHR App second**

- **Phase 1 (HIU — Health Information User):** MediClarity acts as an HIU so patients can connect their ABHA / PHR address, grant time-bounded consent, and pull lab `DiagnosticReportRecord` FHIR bundles directly from ABDM-connected diagnostic labs (HIPs) into MediClarity's non-diagnostic explanation and longitudinal tracking pipeline.
- **Phase 2 (PHR App — conditional on legal & WASA sign-off):** Full PHR app registration (ABHA creation/login, care-context linking, consent dashboard) expands compliance and audit obligations significantly and should follow legal review and an explicit ADR.

### Integration Architecture (Aligning with `docs/security/DATA_FLOW_POLICY.md` & `EGRESS.md`)

1. **Identity & Tenant Binding (N6):** ABHA linkage is bound strictly to the server-derived `userId`/`orgId` (Clerk session); never trust a client-supplied ABHA ID or consentId without verifying server-side ownership.
2. **Non-Diagnostic & Provenance Invariants (N1–N4):** Imported ABDM FHIR `Observation` rows pass through MediClarity's `normalizeLab` and curated LOINC/local-code rules (`src/lib/labs.ts`, `src/lib/loinc.ts`), preserving source reference ranges verbatim without inventing ranges or codes.
3. **Egress & PHI Controls (N5, N7):**
   - ABDM Gateway host must be added to the production outbound egress allowlist (`docs/security/EGRESS.md`) and `DATA_FLOW_POLICY.md` as a new D1/D2/D3 processor once live integration begins.
   - Decrypted FHIR bundles are encrypted at rest with the tenant's DEK (per P2 envelope encryption) and never logged.
   - `dataEraseAt` from `AbdmConsentArtefact` maps into MediClarity's retention sweep so expired consents respect erasure obligations when `accessMode === "VIEW"`.
4. **Adapter Skeleton (`src/lib/interop/abdm/`):**
   - `types.ts`: `AbdmConsentArtefact`, `AbdmHealthInfoRequest`, `AbdmCallbackPayload`, `AbdmGatewayClient`.
   - `crypto.ts`: X25519 keypair generation, HKDF-SHA256 key derivation, AES-256-GCM encryption/decryption.
   - `client.ts`: `AbdmAdapter` (injectable `fetch` + fail-closed callback `signatureVerifier`, zero direct `process.env` reads) + `MockAbdmGateway` for offline tests.

---

## 4. HUMAN_ACTIONS Required Before Live Sandbox / Production

| Action                            | Category                 | What is needed from the Founder                                                                                                                                                                                                         | Unblocks                                                                      |
| --------------------------------- | ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| **HA-018 (Sandbox Registration)** | Credentials & Onboarding | Register organization on the official NHA ABDM Sandbox portal, obtain sandbox `clientId`, `clientSecret`, `hiuId`, and configure webhook callback URLs. Record credentials only in secret storage (never in git).                       | Live ABDM sandbox API verification, Fidelius test-vector verification, T10.10 |
| **Legal & Regulatory Review**     | Legal / Compliance       | Obtain Indian healthcare/privacy counsel review of ABDM HIU vs PHR obligations, DPDPA consent & data-localization requirements, `dataEraseAt` retention duties, and CERT-In / WASA audit prerequisites prior to production empanelment. | Production ABDM onboarding & empanelment                                      |
