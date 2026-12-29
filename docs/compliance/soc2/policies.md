# MediClarity — Draft Security & Operations Policy Suite (SOC 2 Readiness)

> **DRAFT — requires founder review, formal adoption date, and legal review (`HA-008`) before audit reliance.**
> These policies describe MediClarity's intended operating rules and link directly to existing technical controls and documented gaps in this repository. They do not imply SOC 2 certification.

**Organization:** MediClarity
**Policy Owner:** Vedant Mahajan (Founder)
**Review Cadence:** Quarterly or upon material architecture/subprocessor change
**Last Updated:** 2026-12-30

---

## 1. Information Security Policy

- **Purpose:** Protect the confidentiality, integrity, and availability of MediClarity systems and all patient health data (PHI) and user data.
- **Core Non-Negotiables (`MEDICLARITY_BUILD_PLAYBOOK.md` §1, `SECURITY.md`):**
  - Never commit or log PHI, real patient documents, `.env` files, or secrets (`N5`).
  - Never trust client-supplied identity (`userId`, `orgId`, `role`) — derive identity strictly server-side (`N6`).
  - Keep PHI off unapproved external AI processors (`N7`, `docs/security/DATA_FLOW_POLICY.md`).
  - Maintain non-diagnostic health-information boundaries and disclaimers (`N1`–`N4`, `N11`, `docs/clinical/CLINICAL_ACCEPTANCE.md`).
- **Configuration Enforcement:** Server environment variables are schema-validated via `src/lib/env.ts` (enforced repo-wide by `tests/no-stray-env.test.mjs`), and production boot fails closed via `src/lib/production-boot.ts` (`scripts/agent/verify-boot-gate.mjs`).

## 2. Access Control Policy

- **Authentication & Least Privilege:**
  - User authentication is enforced via Clerk server-side `auth()` in `src/middleware.ts` and individual route handlers (`tests/identity-safety.test.mjs`).
  - Multi-tenant / cross-user isolation is verified by `tests/integration/tenant-isolation.test.mjs`. _(Central repository query guards `T2.2` are DONE — `tenantRepos`, 0 direct model imports in `src/app/**`/`src/actions/**`. Organization RBAC route wiring `T7.1`/`T7.2` is IN-REVIEW: models + RBAC matrix landed, live route cutover pending.)_
- **Operator / Admin Access:**
  - `/dashboard/admin` and `/api/admin/*` are gated by `isAdminUser()` (`src/lib/admin.ts`, `ADMIN_USER_IDS` allowlist) and emit `admin_access` events to the hash-chained `AuditLog` (`src/app/api/admin/overview/route.ts`, `src/app/api/admin/feedback/route.ts`).
  - No user-impersonation feature is built — ADR-0041 policy (`T11.7` DONE); support relies on user-initiated shares or user exports.
  - Operator MFA on GitHub, Clerk, cloud consoles, and databases is mandatory (`HA-015`; GitHub branch protection itself is DONE under `HA-001`).
- **API Keys & Share Capabilities:**
  - Lab API keys (`mc_live_*`, `mc_sandbox_*`) are generated with 32 random bytes and stored as SHA-256 hashes (`src/lib/api-keys.ts`).
  - Public share tokens are 32-byte base64url capabilities stored as SHA-256 hashes with 1–30 day expiry and owner-scoped revocation (`src/lib/share.ts`, `src/lib/share-token.ts`).
- **Access Reviews:** Quarterly review of `ADMIN_USER_IDS`, GitHub collaborators, cloud IAM, and vendor dashboard accounts (manual checklist until `T11.7` tooling lands).

## 3. Change Management Policy

- **Branching & Code Review (`docs/adr/0001-branching-model.md`):**
  - Work occurs on task/phase branches; merges to `main` preserve history (`--no-ff`, no force-push or squash of shared branches).
  - GitHub branch protection on `main` requiring status checks and PR discipline is enabled (`HA-001` DONE 2026-12-27; PRs required, 0 approvals for the solo founder).
- **Automated Pre-Commit & CI Gates:**
  - Local hooks (`.husky/pre-commit`, `.husky/commit-msg`, `.husky/pre-push`, `scripts/agent/git-hooks.mjs`, verified by `npm run hooks:doctor`) enforce `gitleaks protect --staged`, `lint-staged`, `npm run typecheck`, `npm test`, Conventional Commits, and `npm run build`.
  - GitHub Actions (`.github/workflows/ci.yml`, `.github/workflows/codeql.yml`, `.github/workflows/voice.yml`) run `lint`, ledger/route coverage checks (`scripts/agent/check-ledger.mjs`, `scripts/agent/check-routes-coverage.mjs`), `typecheck`, `test`, `integration`, `medi-in ratchet`, `safety ratchets`, `web perf`, `build`, `audit`, `format`, `secrets`, and `CodeQL`.
- **Architectural Changes:** Material security, storage, or dependency changes require an ADR in `docs/adr/` (`MEDICLARITY_BUILD_PLAYBOOK.md` §3.10).

## 4. Incident Response Policy

- **Runbooks:** Operational incident triage is defined in `docs/ops/RUNBOOK.md`; personal data breach procedures and notification templates are defined in `docs/compliance/dpdp/breach-runbook.md`.
- **Immediate Containment Controls:**
  - AI task kill switches (`AI_KILL_EXTRACT`, `AI_KILL_SUMMARY`, `AI_KILL_CHAT`, etc. in `src/lib/llm.ts` & `src/lib/env.ts`).
  - Per-user monthly AI budget caps (`AI_MONTHLY_CALL_CAP_PER_USER`, `src/lib/ai-budget.ts`) and per-route token-bucket rate limits (`src/lib/rate-limit.ts`).
  - Audit chain verification (`scripts/security/verify-audit-chain.mjs`) and immutable head export (`scripts/security/export-audit-heads.mjs`, `HA-011`).
- **Vulnerability Disclosure:** External reports follow `SECURITY.md`.

## 5. Vendor & Subprocessor Management Policy

- **Allowlist Governance:** Only processors documented in `docs/security/DATA_FLOW_POLICY.md` may receive MediClarity data, restricted to their permitted data class (`D0`–`D5`).
- **Production Inference Rule:** Hosted Groq inference is refused at production boot and in `getLLM()` unless both ADR-0045 pre-release flags are set (`ALLOW_HOSTED_PHI_LLM` + `PRE_RELEASE_ALLOW_HOSTED_LLM`, `src/lib/env.ts:495-516`); the default provider is the self-hosted OpenAI-compatible gateway (`AI_PROVIDER=gateway`), restricted in prod to HTTPS/private/loopback hosts (`assertAllowedGatewayUrl`, `src/lib/env.ts:73,542`). Ollama was removed (ADR-0046).
- **Transitional Processors & Contracts:** Cloudinary (`HA-012`), Mistral OCR (`T3.10`), and Cloudflare Workers AI (`T10.2`) are tracked for replacement or contractual review. Vendor DPAs and BAAs must be verified and executed before processing regulated production data (`docs/compliance/dpdp/README.md`, `docs/compliance/hipaa/READINESS.md`).
- **Dependency Hygiene:** Production dependencies are gated by `npm audit --omit=dev --audit-level=high` (`.github/workflows/ci.yml`, `docs/adr/0004-dependency-audit-and-update-policy.md`, `docs/adr/0008-worker-undici-exception.md`).

## 6. Business Continuity & Disaster Recovery (BCP/DR) Policy

- **Backups:** Automated MongoDB backups with SHA-256 manifests (`src/lib/backup.ts`, `scripts/ops/backup.mjs`) and verified restore script (`scripts/ops/restore.mjs` requiring explicit `RESTORE` confirmation). Object storage relies on provider versioning/replication (`HA-012`).
- **Deployment & Rollback:** `scripts/ops/deploy.sh` records `.deploy/last-good.sha`; `scripts/ops/rollback.sh` reverts to the last good commit (`docs/ops/RUNBOOK.md`).
- **Testing & Targets:** Integration backup/restore drill (`tests/integration/backup-restore.test.mjs`) runs in CI; formal staging DR drills with measured RPO/RTO (`T9.5`) and production SLO monitoring (`docs/ops/SLO.md`) are required prior to commercial SLA commitments.

## 7. Data Classification Policy

Grounded in `docs/security/DATA_FLOW_POLICY.md` and `docs/security/DATA_INVENTORY.md`:

| Class  | Label                        | Examples                                                                                                                                                   | Handling Rule                                                                                                                         |
| ------ | ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| **D0** | Public / Operational         | Marketing pages, allowlisted OTel spans (`src/lib/telemetry.ts`), allowlisted PostHog events (`src/lib/analytics.ts`), scrubbed logs (`src/lib/logger.ts`) | Permitted in telemetry and public endpoints after allowlist/redaction checks (`src/lib/redact.ts`).                                   |
| **D1** | Identity & Billing           | Clerk IDs, emails, Stripe/Razorpay customer/subscription IDs, GST billing profiles                                                                         | Restricted to auth/billing processors; **never** mix PHI into billing metadata.                                                       |
| **D2** | Structured Health Data (PHI) | Lab results, canonical names, units, printed ranges, flags, corrections, medications, appointments                                                         | Tenant-scoped access, private no-store responses, governed by DPDP consent & erasure.                                                 |
| **D3** | Source Documents (PHI)       | Report PDFs, images, upload chunks                                                                                                                         | EXIF/GPS stripped (`src/lib/upload-security.ts`), magic-byte/size validated, private S3 signed URLs (`HA-012`).                       |
| **D4** | Free-Text PHI                | OCR dumps, summaries, chat conversations, voice transcripts/context                                                                                        | Never logged or exported to telemetry; subject to AI consent gate (`src/lib/consent.ts`) and erasure (`src/lib/account-deletion.ts`). |
| **D5** | Audit Trails                 | `AuditLog` hash chains and erasure tombstones (`src/lib/audit-chain.ts`)                                                                                   | Append-only, pseudonymized IP digests, insert-only DB role + WORM export (`HA-011`).                                                  |

## 8. Acceptable Use Policy (Internal / Operator)

- **Zero Real PHI in Non-Production:** Developers, agents, and tests must use synthetic fixtures only (`N5`, `eval/heldout/`, `tests/fixtures/`). Real patient files must never be committed to git, stored on unencrypted personal disks, or pasted into prompts/logs (`HA-017`).
- **Secrets Hygiene:** Credentials belong strictly in deployment secret stores or local `.env` (gitignored); never embed credentials in `.env.example`, docs, or source code (`.gitleaks.toml`).
- **Egress & Tooling:** Outbound document fetching in code must use `safeFetchDocument()` (`src/lib/safe-fetch.ts`); production egress must be restricted to documented endpoints (`docs/security/EGRESS.md`).
