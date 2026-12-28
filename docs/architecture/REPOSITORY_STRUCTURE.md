# Repository structure

_Last updated: 2026-12-28. Architectural boundary decision: [ADR-0039](../adr/0039-monorepo-deferral.md)._

MediClarity stays a single root Next.js package (`src/`) with standalone non-Next.js runtimes isolated in sibling directories (`cloudflare/`, `services/`, `sdks/`). Splitting into `apps/web` + `packages/core` is intentionally deferred until the async BullMQ worker (`T3.5`) needs an independent container image without Next.js/React dependencies.

## Top-level layout

```text
.
├── .github/                  CI workflows, CodeQL, security scans, PR/issue templates, CODEOWNERS
├── .husky/                   Local git hooks delegating to scripts/agent/git-hooks.mjs
├── cloudflare/voice-agent/   Isolated Cloudflare Workers voice runtime (own package.json & tests)
├── config/                   Declarative runtime config (llm-routes.yaml)
├── deploy/                   Docker Compose, Kubernetes manifests, env templates, observability configs
├── docs/                     ADRs, architecture, compliance, security, design, eval, ops, runbooks, ledger
├── eval/                     Gold and held-out evaluation datasets/runners (eval/private/ gitignored)
├── ml/                       Optional lab-extraction LoRA starting point (not deployed)
├── public/                   Static web assets and vendored CC-BY 4.0 3D anatomy meshes
├── sample-reports/           Fixture index only (sample-reports/*.pdf gitignored)
├── scripts/                  Domain-grouped maintenance, CI, benchmark, dev, ops, security, seed scripts
├── sdks/                     Lab API client SDKs (ts/, python/)
├── services/                 Standalone Python OCR microservices (ocr-docling/, ocr-paddleocr/)
├── src/                      Next.js 15 application and server core
└── tests/                    Unit, property, integration, security, e2e, and suite benchmarks
```

## Inside `src/`

| Directory         | Responsibility                                                                                        | Boundary rule                                                                          |
| ----------------- | ----------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `src/app/`        | Next.js App Router pages, layouts, and API route handlers (`src/app/api/**/route.ts`).                | No direct `@/models/*` imports (ESLint `T2.2`); use `tenantRepos`/`systemRepos`.       |
| `src/actions/`    | Server actions.                                                                                       | Same repository-layer rule as `src/app/`.                                              |
| `src/components/` | Shared React UI components (including shadcn primitives under `src/components/ui/`).                  | Information-only disclaimers preserved on all AI surfaces (`N4`).                      |
| `src/config/`     | Product plans, entitlements, voice languages, and static configuration.                               | Pure constants/helpers.                                                                |
| `src/data/`       | Curated data tables (`analytes.v1.json`, `disposable-email-domains.json`).                            | Only curated, reviewed codes (`N3`).                                                   |
| `src/models/`     | Mongoose schemas.                                                                                     | Imported through `src/server/repositories/` from app routes/actions.                   |
| `src/server/`     | Server-only boundaries: `crypto/`, `repositories/`, `llm/`, `ocr/`, `scale/`, `security/`.            | Envelope encryption, tenant scoping, PHI provider routing (`N7`), egress scrubbing.    |
| `src/lib/`        | Pure domain helpers and integrations (extraction, FHIR, interop, billing, authz, expansion, anatomy). | Read env exclusively via `serverEnv`/`clientEnv` in `src/lib/env.ts` (`no-stray-env`). |
| `src/store/`      | Client state stores.                                                                                  | Never holds secrets or authoritative tenant/role identity (`N6`).                      |
| `src/types/`      | Shared TypeScript ambient/domain types.                                                               | Types only.                                                                            |

## Inside `scripts/`

No loose scripts live directly in `scripts/`. See [`scripts/README.md`](../../scripts/README.md) for the index of all 9 subdirectories (`account/`, `agent/`, `benchmarks/`, `company/`, `dev/`, `migrations/`, `ops/`, `security/`, `seed/`).

## Inside `tests/`

| Directory / pattern                | Runner                     | Notes                                                                                 |
| ---------------------------------- | -------------------------- | ------------------------------------------------------------------------------------- |
| `tests/*.test.mjs`                 | `npm test`                 | Flat on purpose — pinned by `tests/script-globs.test.mjs` (unit + property + meta).   |
| `tests/security/*.test.mjs`        | `npm run test:security`    | Security regression suite (`T2.19`: upload, SSRF, injection, `[id]` authz, headers).  |
| `tests/integration/*.test.mjs`     | `npm run test:integration` | Real MongoDB handlers via `mongodb-memory-server` (or CI `mongo:7` service).          |
| `tests/e2e/bypass-safety.test.mjs` | `npm run coverage`         | Guarantees no auth-bypass flag re-enters production builds.                           |
| `tests/e2e/browser/`               | `npm run test:e2e`         | Playwright browser specs (signed-in flows gated by `E2E_CLERK_AVAILABLE`).            |
| `tests/benchmarks/`                | `npm run bench:*`          | Integration-style benchmark suites (API, billing, share, Lighthouse, MediClarity-IN). |
| `tests/fixtures/`, `tests/safety/` | Used by unit/safety suites | Synthetic fixtures and red-team prompt corpus only — never real patient data (`N5`).  |

## Where to put new files

- **New pure server boundary** (encryption, queueing, egress, gateway): `src/server/<domain>/`.
- **New API route**: `src/app/api/<path>/route.ts` + register in `docs/architecture/ROUTES.md` (`check-routes-coverage.mjs`).
- **New migration**: `scripts/migrations/<YYYYMMDD>-<name>.ts` (dry-run by default, refuse production).
- **New benchmark**: pure Node or Python harness in `scripts/benchmarks/`; Mongo/browser suite in `tests/benchmarks/`.
- **New script for local QA / assets**: `scripts/dev/`.
- **New operational script**: `scripts/ops/`.
- **New decision**: append `docs/adr/<NNNN>-<slug>.md` and add a row to `docs/README.md`.
- **Never commit**: `.env`, `.dev.vars`, `*.traineddata`, `*.gguf`, `*.safetensors`, `*.onnx`, `sample-reports/*.pdf`, `eval/private/*`, or real PHI.

## Deferred structural refactors

- **`src/lib/` domain subdirectories** (124 top-level files): deferred to a dedicated refactor PR to avoid unnecessary import churn across routes and tests during feature/hardening work.
- **Monorepo workspace split (`apps/web`, `apps/worker`, `packages/core`)**: deferred per [ADR-0039](../adr/0039-monorepo-deferral.md) until `T3.5` requires an isolated worker container image.
