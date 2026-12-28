# Documentation index

Everything the repository documents, and where to look when you need to change something.

## Start here

| Document                                                             | What it is                                                                                                               | Read it when                                                           |
| -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------- |
| [../MEDICLARITY_BUILD_PLAYBOOK.md](../MEDICLARITY_BUILD_PLAYBOOK.md) | The authoritative build plan: phases P0–P13, the Non-Negotiables (§1), the Operating Contract (§3), and every task spec. | Before any change, and whenever you need to know what a task requires. |
| [../AGENTS.md](../AGENTS.md)                                         | Repository instructions for agents. It defers to the playbook; the playbook wins on any conflict.                        | You are an agent working in this repo.                                 |
| [../README.md](../README.md)                                         | Product overview, local setup, and the commands a contributor needs.                                                     | Setting up a machine or finding the right command.                     |
| [../SECURITY.md](../SECURITY.md)                                     | How to report a vulnerability.                                                                                           | Reporting a security issue.                                            |

## Agent ledger

Maintained by the Orchestrator. These three files are the working state of the build.

| Document                                         | What it is                                                                                                                                                                              |
| ------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [agent/PROGRESS.md](agent/PROGRESS.md)           | The task ledger: every playbook task with its status, branches, commits, ADRs, and verifier verdicts. Also the current position, next tasks, and open risks. Start here to resume work. |
| [agent/FINDINGS.md](agent/FINDINGS.md)           | Every verifier finding, with severity, evidence, recommendation, owner task, and status.                                                                                                |
| [agent/HUMAN_ACTIONS.md](agent/HUMAN_ACTIONS.md) | The escalation queue: money, legal or compliance sign-off, real credentials, production PHI deploys, external communications.                                                           |

## Architecture and clinical documentation

| Document                                                                     | What it is                                                                                                   | Status  |
| ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ | ------- |
| [architecture/CURRENT.md](architecture/CURRENT.md)                           | How the system is actually structured, with data flows and processors.                                       | Current |
| [architecture/REPOSITORY_STRUCTURE.md](architecture/REPOSITORY_STRUCTURE.md) | Annotated repository layout, ownership boundaries, and where to place new code, scripts, tests, and docs.    | Current |
| [architecture/ROUTES.md](architecture/ROUTES.md)                             | Every `src/app/api/**/route.ts` with method, auth mode, tenant filter, rate limit, PHI touched, and callers. | Current |
| [clinical/SURFACES.md](clinical/SURFACES.md)                                 | Every patient-facing AI surface, so the disclaimer requirement (N4) can be checked mechanically.             | Current |
| [security/DATA_FLOW_POLICY.md](security/DATA_FLOW_POLICY.md)                 | Which processors may receive which data classes now, and the target state.                                   | Current |
| [security/KEY_BASED_PROTECTION.md](security/KEY_BASED_PROTECTION.md)         | 5-layer key-based zero-leak protection architecture, free-tier setup, and E2EE trade-offs.                   | Current |
| [quality/INVARIANTS.md](quality/INVARIANTS.md)                               | Every invariant the code relies on, with its evidence level (exhaustive, property, unit, meta, gap).         | Current |
| [performance/BENCHMARKS.md](performance/BENCHMARKS.md)                       | Every measured performance number and floor, with the harness to reproduce it.                               | Current |
| [design/DESIGN_SYSTEM.md](design/DESIGN_SYSTEM.md)                           | Tokens, type, rules and the per-page audit matrix for the whole product's design.                            | Current |

## Architecture decision records

Numbered, append-only, never deleted. A superseded ADR is marked as such and stays in place.

| ADR                                                                                                                              | Decision                                                                                                           |
| -------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| [adr/0000-template.md](adr/0000-template.md)                                                                                     | Template for new ADRs.                                                                                             |
| [adr/0001-branching-model.md](adr/0001-branching-model.md)                                                                       | Branching model: one branch per phase, one per task, `--no-ff` merges, Conventional Commits with `Refs: T<n>.<m>`. |
| [adr/0002-adopt-build-playbook.md](adr/0002-adopt-build-playbook.md)                                                             | The build playbook replaces the earlier Agent 0–5 plan.                                                            |
| [adr/0003-node-runtime-and-prettier.md](adr/0003-node-runtime-and-prettier.md)                                                   | Node 24 runtime, supported range, Prettier adoption.                                                               |
| [adr/0004-dependency-audit-and-update-policy.md](adr/0004-dependency-audit-and-update-policy.md)                                 | Dependency pinning, `npm audit` gate, Renovate over Dependabot.                                                    |
| [adr/0005-secret-scanner-coverage-and-historical-disclosures.md](adr/0005-secret-scanner-coverage-and-historical-disclosures.md) | Gitleaks coverage and the handling of credentials found in history.                                                |
| [adr/0006-local-git-hooks.md](adr/0006-local-git-hooks.md)                                                                       | Local git hooks mirroring the CI gates, and the fail-closed policy.                                                |
| [adr/0007-dependency-hygiene.md](adr/0007-dependency-hygiene.md)                                                                 | Verified dependency removals, explicitly declared type-only dependencies, and the knip gate.                       |
| [adr/0008-worker-undici-exception.md](adr/0008-worker-undici-exception.md)                                                       | Accepted exception for the worker's transitive `undici` advisory, with scope and expiry.                           |
| [adr/0009-curated-analyte-table.md](adr/0009-curated-analyte-table.md)                                                           | The curated analyte table: provenance, critical-bound policy, review states.                                       |
| [adr/0010-mapper-and-renormalization.md](adr/0010-mapper-and-renormalization.md)                                                 | Table-driven name mapping and the re-normalization replay.                                                         |
| [adr/0011-product-analytics-allowlist.md](adr/0011-product-analytics-allowlist.md)                                               | Product analytics through a closed event allowlist, with no browser SDK.                                           |
| [adr/0012-retest-reminders.md](adr/0012-retest-reminders.md)                                                                     | Retest reminders: cron sweep, database idempotency, one PHI-free template, Resend over fetch.                      |
| [adr/0013-multi-currency-billing.md](adr/0013-multi-currency-billing.md)                                                         | Two payment providers (Stripe USD, Razorpay INR) behind one provider-neutral entitlement path.                     |
| [adr/0014-medgemma-2-adoption.md](adr/0014-medgemma-2-adoption.md)                                                               | What MediClarity takes from MedGemma 2 and its ecosystem (ideas only), and what it rejects.                        |
| [adr/0015-startup-run-operating-contract.md](adr/0015-startup-run-operating-contract.md)                                         | Startup-run operating contract and model routing.                                                                  |
| [adr/0016-core-wedge-and-feature-flags.md](adr/0016-core-wedge-and-feature-flags.md)                                             | Core wedge lock and secondary-feature flags.                                                                       |
| [adr/0017-rcv-deferral.md](adr/0017-rcv-deferral.md)                                                                             | Defer RCV trend significance until a real analytical CV exists.                                                    |
| [adr/0018-ocr-stack.md](adr/0018-ocr-stack.md)                                                                                   | OCR stack: pdf.js first, docTR for scans/photos, VLM escalation.                                                   |
| [adr/0019-local-llm-adoption.md](adr/0019-local-llm-adoption.md)                                                                 | Superseded by ADR-0046 (historical local LLM adoption context).                                                    |
| [adr/0020-benchmark-deferrals.md](adr/0020-benchmark-deferrals.md)                                                               | Formal deferrals for unmeasured benchmark dimensions.                                                              |
| [adr/0021-no-local-models-on-dev-pc.md](adr/0021-no-local-models-on-dev-pc.md)                                                   | No local model execution on the developer PC.                                                                      |
| [adr/0022-voice-hosted-measurement-scope.md](adr/0022-voice-hosted-measurement-scope.md)                                         | Voice measurement scope: hosted STT only, local voice deferred.                                                    |
| [adr/0023-upload-trust-roadmap.md](adr/0023-upload-trust-roadmap.md)                                                             | Upload trust slice shipped; deferred items recorded explicitly.                                                    |
| [adr/0024-dpdp-data-rights-architecture.md](adr/0024-dpdp-data-rights-architecture.md)                                           | DPDP data rights, storage encryption, and abuse posture.                                                           |
| [adr/0025-lab-api-async-sandbox-webhooks.md](adr/0025-lab-api-async-sandbox-webhooks.md)                                         | Lab API async jobs, sandbox keys, and signed webhooks.                                                             |
| [adr/0026-final-audit-deferrals.md](adr/0026-final-audit-deferrals.md)                                                           | Final-audit deferrals: Hindi scope, unmet targets, critic substitution.                                            |
| [adr/0027-bundle-deferrals.md](adr/0027-bundle-deferrals.md)                                                                     | Bundle deferrals: `tailwind-merge` `cn()`, Clerk scoping, landing floor.                                           |
| [adr/0028-turbopack-and-clerk-costs.md](adr/0028-turbopack-and-clerk-costs.md)                                                   | Turbopack production build rejected; Clerk runtime costs measured.                                                 |
| [adr/0029-critical-css-deferral.md](adr/0029-critical-css-deferral.md)                                                           | Critical-CSS inlining deferred; dead dark CSS removed.                                                             |
| [adr/0030-build-typecheck-relocation.md](adr/0030-build-typecheck-relocation.md)                                                 | Build-time typecheck relocated to pre-commit and CI gates.                                                         |
| [adr/0031-extraction-and-upload-identity.md](adr/0031-extraction-and-upload-identity.md)                                         | Identify prepared uploads and version extraction settings.                                                         |
| [adr/0032-local-eval-review.md](adr/0032-local-eval-review.md)                                                                   | Local evaluation review workflow.                                                                                  |
| [adr/0033-interrupted-writes.md](adr/0033-interrupted-writes.md)                                                                 | Recovery for interrupted uploads and corrections.                                                                  |
| [adr/0034-envelope-encryption-and-kms.md](adr/0034-envelope-encryption-and-kms.md)                                               | Application-level envelope encryption and KMS abstraction.                                                         |
| [adr/0035-llm-gateway-and-structured-output.md](adr/0035-llm-gateway-and-structured-output.md)                                   | Self-hosted LLM gateway, structured output grounding, fallback policy, and prompt-injection guard.                 |
| [adr/0036-open-ocr-interface-and-parity.md](adr/0036-open-ocr-interface-and-parity.md)                                           | Open OCR provider interface and the Mistral parity rule.                                                           |
| [adr/0037-organization-model-and-rbac.md](adr/0037-organization-model-and-rbac.md)                                               | Organization model, multi-tenant context, and RBAC policy.                                                         |
| [adr/0038-p10-expansion-flags-and-scope.md](adr/0038-p10-expansion-flags-and-scope.md)                                           | P10 flagged expansion modules and non-diagnostic scope.                                                            |
| [adr/0039-monorepo-deferral.md](adr/0039-monorepo-deferral.md)                                                                   | Deferral of monorepo split (`apps/web`, `apps/worker`, `packages/core`).                                           |
| [adr/0040-model-selection-and-benchmarks.md](adr/0040-model-selection-and-benchmarks.md)                                         | Self-hosted inference model selection and benchmark grounding.                                                     |
| [adr/0041-admin-access-no-impersonation.md](adr/0041-admin-access-no-impersonation.md)                                           | Admin access policy: no impersonation, fail-closed audit.                                                          |
| [adr/0042-reject-blood-adopt-verification-patterns.md](adr/0042-reject-blood-adopt-verification-patterns.md)                     | Reject pre-alpha `anomalyco/blood` runtime; adopt shrinking property tests, `test:changed`, and Lab API speedups.  |
| [adr/0043-multimodal-report-types-and-oss-stack.md](adr/0043-multimodal-report-types-and-oss-stack.md)                           | Proposed strategy for X-ray/DICOM, ECG, pathology, Rx, discharge, and OSS license boundaries (research only).      |
| [adr/0044-data-platform-scale-plan.md](adr/0044-data-platform-scale-plan.md)                                                     | Data platform scale plan: stay on MongoDB with sharding/archival triggers vs PostgreSQL migration.                 |
| [adr/0045-pre-release-free-tier-hosted-llm.md](adr/0045-pre-release-free-tier-hosted-llm.md)                                     | Double-gated pre-release hosted LLM mode (Groq free tier) with automatic egress PII scrubbing.                     |
| [adr/0046-remove-ollama.md](adr/0046-remove-ollama.md)                                                                           | Remove Ollama from runtime, dependencies, and config; default to self-hosted OpenAI-compatible gateway.            |
| [research/MULTI_MODAL_REPORTS_AND_OPEN_SOURCE.md](research/MULTI_MODAL_REPORTS_AND_OPEN_SOURCE.md)                               | Live-verified catalog of 15 medical report types, 28+ OSS repos/licenses, architecture, and phased rollout plan.   |

## Adding documentation

- Decisions, not status: anything that would be argued about later goes in `docs/adr/` as a new numbered ADR.
- Agent working state goes in `docs/agent/` (`PROGRESS.md`, `FINDINGS.md`, `HUMAN_ACTIONS.md`).
- Patient-facing or clinical claims belong in `docs/clinical/`, and must stay informational (playbook §1 N1).
- Anything naming a processor that receives PHI must match `docs/security/DATA_FLOW_POLICY.md` once that file exists.
