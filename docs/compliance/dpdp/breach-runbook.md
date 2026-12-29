# MediClarity — DPDP Personal Data Breach Response Runbook & Templates

> **DRAFT — requires legal review before operational reliance.**
> Notification deadlines, thresholds, and regulatory contacts must be verified against the **notified DPDP Rules text** and **CERT-In Directions** with qualified Indian counsel before any production launch.

**Owner:** Vedant Mahajan (solo founder / incident commander)
**Related Docs:** `docs/ops/RUNBOOK.md`, `docs/ops/SLO.md`, `docs/security/AUDIT_LOG.md`, `docs/security/THREAT_MODEL.md`

---

## 1. What Constitutes a Personal Data Breach

Under Section 2(u) of the DPDP Act, 2023, a **"personal data breach"** means any unauthorized processing of personal data or accidental disclosure, acquisition, sharing, use, alteration, destruction, or loss of access to personal data that compromises its confidentiality, integrity, or availability.

In MediClarity, examples include:

- Unauthorized read/export of MongoDB collections (**D1/D2/D4**) or object storage (**D3** — Cloudinary or S3).
- Cross-tenant data exposure via an API bug or misconfigured share link.
- Unintended egress of PHI to logs, error tracking, analytics, or an unapproved LLM provider.
- Compromise of signing secrets (`AUDIT_HASH_SECRET`, `VOICE_SERVICE_SECRET`, `VOICE_CAPABILITY_SECRET`), Clerk admin access, or vendor credentials.
- Tampering or unexpected sequence breaks detected in `AuditLog`.

---

## 2. Five-Phase Response Process (Repo-Grounded Actions)

### Phase 1 — Detect & Triage (Target: Immediate upon alert/report)

1. Check system telemetry and status (`GET /api/status`, `GET /api/health` with `HEALTH_PROBE_SECRET`, Grafana/Prometheus alerts in `deploy/observability/` if deployed, error tracker via `src/lib/error-tracking.ts`).
2. Check vulnerability disclosures (`SECURITY.md` reporting channel) or failed webhook/admin anomalies in `/dashboard/admin` (`src/app/api/admin/overview/route.ts`).
3. Open an internal incident record using the **Internal Incident Log Template** (§4.1). **Never paste real PHI or raw secrets into incident logs, git commits, or chat.**

### Phase 2 — Contain & Preserve Evidence

Execute the minimal containment steps matching the affected surface (per `docs/ops/RUNBOOK.md`):

1. **Disable affected AI paths immediately:** Set `AI_KILL_<TASK>=true` (`extract`, `summary`, `chat`, `triage`, `translate`, `scheduler`, `visualize`, `enrich`, `follow-up` in `src/lib/env.ts`) and restart the app.
2. **Rotate compromised credentials:** Rotate secrets in the deployment secret store (Clerk, MongoDB, S3/Cloudinary, Stripe, Razorpay, Resend, `AUDIT_HASH_SECRET`, `VOICE_*_SECRET`). _Note:_ `VOICE_CAPABILITY_SECRET_PREVIOUS` / `VOICE_SERVICE_SECRET_PREVIOUS` rotation fallback **is** wired (`verifyWithRotation` also accepts the previous secret, `src/lib/voice-auth.ts:136-148,224-241`; T2.17 DONE) — set the old value as `*_PREVIOUS` before rotating so active 120s voice tokens stay valid through the grace window, then drop `*_PREVIOUS` once issued tokens expire.
3. **Revoke compromised API keys or share links:** Mark compromised `ApiKey` rows revoked (`revokedAt`) or `VaultShare` rows revoked (`revokedAt`).
4. **Verify audit chain integrity:** Run:
   ```bash
   node --experimental-strip-types scripts/security/verify-audit-chain.mjs
   ```
   and export current heads (`scripts/security/export-audit-heads.mjs`) for preservation.
5. **Preserve forensic logs** (application JSON logs, DB access logs, vendor access logs) without altering timestamps.

### Phase 3 — Assess Scope & Impact

Determine:

- **Which data classes** were affected (`D0`–`D5` per `docs/security/DATA_FLOW_POLICY.md`).
- **Which principals/records** were exposed (count of affected users, whether D2/D3/D4 health documents or D1 identity/billing data were involved).
- **Root cause** (application bug, credential compromise, vendor incident, misconfiguration).
- **Whether data was encrypted or pseudonymized** (note honestly: `Report.ocr`/`summary`, the encrypted `LabResult` fields, and `Conversation.context` are envelope-encrypted at the app layer **only when `KMS_PROVIDER` is configured** — prod-viable today is `vault` only (`local`/`aws` refused at prod boot, `src/lib/env.ts:517-526`) — and otherwise `Plain`; provider volume/SSE is a separate layer).

### Phase 4 — Notify Regulators & Affected Data Principals

**Consult qualified Indian counsel immediately upon confirming a personal data breach.**

1. **Data Protection Board of India (DPBI):** Under DPDP Act s.8(6), notify the Board in the form and manner prescribed by the DPDP Rules.
   - _Timeline:_ **Verify exact initial and follow-up notification deadlines against the notified DPDP Rules text with counsel** (do not rely on unverified assumptions).
2. **Affected Data Principals (Users):** Under DPDP Act s.8(6), notify each affected Data Principal in clear, plain language (including English and applicable Eighth Schedule languages as required).
   - _Timeline:_ **Verify exact timeline and contents against the notified DPDP Rules text with counsel.**
3. **CERT-In (Indian Computer Emergency Response Team):** Evaluate whether the incident falls under CERT-In's cybersecurity incident directions (commonly cited 6-hour reporting window for specified incident types — **verify applicability, thresholds, and exact reporting workflow with counsel**).
4. **B2B Lab Customers / Subprocessors:** Notify affected Lab API customers per contract/DPA terms (none executed yet; `T7.15` pilot kit).

### Phase 5 — Remediate & Post-Incident Review

1. Fix the underlying vulnerability on a task branch, add a regression test (e.g., `tests/integration/tenant-isolation.test.mjs`, `tests/benchmarks/benchmark-malicious.mjs`), and pass all gates (`npm run lint`, `npm run typecheck`, `npm test`, `npm run build`).
2. Record root cause, blast radius, and corrective actions in `docs/agent/FINDINGS.md` and an ADR if architectural controls change.
3. Update `docs/security/THREAT_MODEL.md` and `docs/security/ASVS.md`.

---

## 3. Gaps Affecting Breach Readiness Today

- **Audit log WORM protection (`HA-011`):** Production DB insert-only role and daily WORM S3 head export are not yet provisioned in a live environment.
- **Field-level PHI encryption (`T2.3` / `T2.4`):** live-wired in `tenantRepos` when `KMS_PROVIDER` is set (`vault` only prod-viable today; AWS KMS SDK client unwired and prod boot refuses `aws`). Prod boot does **not** currently require `KMS_PROVIDER`, so when it is unset the listed PHI fields stay `Plain` and a raw DB snapshot leak would expose D2/D4 content. Provisioning prod KMS is `HA-015`.
- **Alertmanager destination (`docs/ops/SLO.md`):** External paging/alerting webhook destination is an open `HA`.
- **Voice Durable Object erasure (`cloudflare/voice-agent/src/server.ts`):** Separate from MongoDB; must be inspected/purged separately in an incident.

---

## 4. Draft Templates

### 4.1 Internal Incident Log Template (No Real PHI)

```markdown
- Incident ID: INC-YYYY-NNNN
- Detected At (IST / UTC):
- Reported By / Alert Source:
- Severity: [P0 Critical PHI | P1 Security/Auth | P2 Operational]
- Affected Components / Data Classes (D0-D5):
- Estimated Count of Affected Users (no names/IDs in shared notes):
- Containment Actions Taken (with timestamps):
- Audit Chain Verify Output (`verify-audit-chain.mjs`):
- Counsel Engaged At:
- DPBI Notification Required? [Yes / No / Pending counsel] — Sent At:
- User Notification Required? [Yes / No / Pending counsel] — Sent At:
- CERT-In Assessment: [Pending counsel]
- Root Cause & Remediation PR/Commit:
```

### 4.2 Regulatory Notification Template — DPBI (DRAFT — Verify Against Notified DPDP Rules Form)

```text
DRAFT — REQUIRES LEGAL COUNSEL REVIEW BEFORE SENDING

To: Data Protection Board of India (via prescribed portal/channel)
Subject: Personal Data Breach Intimation under Section 8(6) of the DPDP Act, 2023

1. Data Fiduciary Details:
   - Name & Entity: [TBD by founder — HA]
   - Grievance Officer / Contact Person: [TBD by founder — HA]
2. Incident Summary (Factual, Non-Speculative):
   - Date & Time of Discovery: [YYYY-MM-DD HH:MM IST]
   - Nature of Breach: [Unauthorized access / disclosure / loss / alteration]
   - Likely Cause (Preliminary / Confirmed): [Summary]
3. Scope of Affected Data & Principals:
   - Categories of Personal Data Affected: [e.g., Account identifiers / lab report documents / structured values]
   - Approximate Number of Affected Data Principals: [Count]
4. Containment & Mitigation Steps Taken:
   - [e.g., Disabled affected route/key, rotated secrets, patched access check, verified audit chain]
5. Communication to Affected Data Principals:
   - [Status and timestamp of user notifications]
6. Follow-up Details:
   - Additional forensic findings will be submitted within the prescribed follow-up window.
```

### 4.3 Affected User Notification Template (DRAFT — Requires Counsel Review)

```text
DRAFT — REQUIRES LEGAL COUNSEL REVIEW BEFORE SENDING

Subject: Important security notice regarding your MediClarity account

Hello,

We are writing to inform you about a security incident at MediClarity that may have affected some of your personal data.

What happened:
[Clear, factual summary of the incident and when it occurred/was discovered.]

What data was involved:
[Specific categories involved — e.g., account email, uploaded lab report PDFs, extracted values — or state what was NOT involved.]

What we have done:
[Concrete containment steps taken: e.g., revoked compromised credentials, patched the affected endpoint, rotated secrets.]

What you can do to protect yourself:
- Sign out and review active sessions or revoke any API keys / public share links you created in MediClarity.
- Be cautious of unexpected emails or messages referencing your health reports.
- You may download a copy of your data or permanently delete your account at any time in Settings -> Privacy & your data.

How to contact us:
If you have questions or concerns, please contact our Grievance Officer at [TBD by founder — HA].

Sincerely,
[TBD by founder — HA]
MediClarity
```
