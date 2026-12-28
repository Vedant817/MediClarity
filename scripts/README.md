# Scripts

All repository scripts are grouped by responsibility. Do not place loose scripts directly in `scripts/`.

| Directory     | Purpose                                                                                                                                 | Key commands                                                                   |
| ------------- | --------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| `account/`    | Account erasure and Node alias helper for standalone scripts.                                                                           | `node scripts/account/erase-user.mjs`                                          |
| `agent/`      | CI checks, git hooks, ledger validation, OpenAPI validation, route coverage, boot-gate verification, and test-changed runner.           | `node scripts/agent/check-ledger.mjs`, `npm run hooks:doctor`                  |
| `benchmarks/` | Pure Node micro-benchmarks, safety ratchets, Python OCR/voice harnesses, bundled OFL fonts, and committed screening result artifacts.   | `npm run bench`, `npm run bench:ocr`, `scripts/benchmarks/medi_in_generate.py` |
| `company/`    | Financial model generator for planning docs.                                                                                            | `node --experimental-strip-types scripts/company/build-financial-model.ts`     |
| `dev/`        | Local visual QA, 3D anatomy mesh utilities, PDF text extraction, and doctor-packet verification scripts.                                | `npm run measure:render`, `node scripts/dev/verify-doctor-packet.mjs`          |
| `migrations/` | Dry-run-by-default database migrations (personal-org backfill, Cloudinary hardening, PHI encryption, share token hashing, renormalize). | `node --experimental-strip-types scripts/migrations/run-renormalize.mjs`       |
| `ops/`        | Operational runbooks and maintenance tools (backup, restore, deploy, rollback, quota and billing reconciliation).                       | `node --experimental-strip-types scripts/ops/reconcile-billing.mjs`            |
| `security/`   | Audit-chain verification, immutable audit-head export, and plaintext-PHI scanner.                                                       | `node scripts/security/verify-audit-chain.mjs`                                 |
| `seed/`       | Development-only database seeders (guarded by `ALLOW_DEVELOPMENT_FIXTURES=true`).                                                       | `npx tsx scripts/seed/physicians.ts`                                           |

Integration-style benchmark harnesses (API, billing, share, Lighthouse, MediClarity-IN end-to-end) live in `tests/benchmarks/` alongside the other test harnesses.
