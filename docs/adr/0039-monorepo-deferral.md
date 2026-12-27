# ADR-0039: Deferral of Monorepo Split (`apps/web`, `apps/worker`, `packages/core`)

- **Status:** Accepted
- **Date:** 2026-12-26
- **Refs:** T3.0, P3

## Context

Playbook T3.0 proposes evaluating a monorepo migration (`apps/web`, `apps/worker`, `packages/core`) before introducing the BullMQ worker and shared libraries. Today MediClarity uses a single root Next.js package plus `cloudflare/voice-agent/` as an isolated Cloudflare Workers workspace and `services/ocr-docling/` + `sdks/` as self-contained sibling directories.

## Decision

**Defer** moving `src/` into `apps/web` + `packages/core` until a second Node/TypeScript runtime actually needs independent deployment and package versioning. Instead:

- Pure server modules live cleanly under `src/server/{crypto,repositories,llm,ocr,scale}/` with strict boundaries enforced by ESLint (`no-restricted-imports` banning `@/models/*` in `src/app/**` and `src/actions/**`) and Node test suites.
- Standalone runtimes stay isolated in their own directories (`cloudflare/voice-agent/`, `services/ocr-docling/`, `sdks/ts/`, `sdks/python/`) without paying Turborepo/pnpm workspace migration churn across 800+ tests, CI workflows, and Husky hooks.

## Consequences

- Zero risk of breaking existing CI/build/lint/test paths during P2–P11 hardening.
- Trigger to revisit: when the BullMQ async worker (`T3.5`) builds as a separate production container image whose dependency graph must exclude Next.js/React, extract `packages/core` in a dedicated PR.
