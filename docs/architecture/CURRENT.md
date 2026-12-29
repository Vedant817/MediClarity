# Current architecture (T0.11 baseline)

Generated at v0.2.0-rc (commit `f2ef657`, 2026-10-15). Live checked by `npm run lint && npm run typecheck && npm test && npm run build` (219/219 tests pass) before this document was written.

> **Superseded snapshot (F-P13-10, 2026-12-30):** this T0.11 baseline is kept as history. Its route/model/page counts and provider description (Groq-or-Ollama, hand-rolled tenant filters, direct model imports in routes) are **no longer current**: Ollama was removed (ADR-0046; the self-hosted gateway is the default), tenant access goes through `tenantRepos` (`T2.2` DONE), and live route counts are enforced by `scripts/agent/check-routes-coverage.mjs` + [ROUTES.md](ROUTES.md) (its per-route "models imported" column is itself a T0.10 baseline artifact — routes now import models only via `tenantRepos`). For current data-flow/processor truth see `docs/security/DATA_FLOW_POLICY.md` and [CORE_WEDGE.md](CORE_WEDGE.md).

## Runtime shape

```mermaid
graph TB
    browser["Browser / patient (Clerk session cookie)"]
    mw["src/middleware.ts<br/>Clerk clerkMiddleware<br/>public vs protected routes"]
    layout["src/app/(app)/layout.tsx<br/>requireUser() — new server choke point"]
    pages["22 pages<br/>(13 of them 'use client')"]
    api["35 API routes in src/app/api/**<br/>31 read auth() in-route, 4 exempt (share/api-key/stripe/voice)"]
    models["15 Mongoose models<br/>imported directly by 26 route files"]
    mongo["MongoDB (mongod)<br/>mongod 7.0 — tenant filter is hand-rolled per route"]
    mistral["Mistral OCR (transitional)"]
    groq["Groq or Ollama — provider-switched via AI_PROVIDER env (transitional: dominates PHI paths)"]
    cloudinary["Cloudinary (transitional PHI storage)"]
    worker["Cloudflare Workers voice agent (Agents + @cloudflare/voice + Workers AI LLM/STT)"]
    stripe["Stripe (billing/payments)"]

    browser --> mw --> layout --> pages
    browser --> mw --> api
    api --> models --> mongo
    api --> mistral
    api --> groq
    api --> cloudinary
    api --> stripe
    browser --> worker
    worker --> groq
```

## Client vs server rendering

- 21/22 pages render as server components for identity purposes only. Clerk's middleware is still the outer gate. As of `9da3a85` a server layout in `(app)/` re-checks identity, so a missing middleware cannot silently open `/dashboard` (verified: removing the middleware left the dev build returning 404 on every protected page).
- 13 of the 14 dashboard pages are `"use client"`, which means they cannot call `auth()` themselves. The server layout covers them.

## Route summary (full inventory: [ROUTES.md](ROUTES.md))

- 35 routes total (OpenAPI-like inventory: methods, in-route auth, models imported, rate-limit, zod, LLM, try/catch for each).
- 31 of 35 read identity server-side. 4 are deliberately unauthenticated (`/api/webhooks/stripe` via signature, `/api/v1/structure` via API key, `/api/voice/context` via app token, `/api/share/[token]` via share token).
- 26 route files import Mongoose models directly. There is no repository layer; tenant filtering is hand-rolled per route. This is the volume that P2 (repository + RLS) must eat.
- Only 4 routes carry a rate-limit/quotaset (`api-keys`, `reports/ingest`, `upload`, `user-data`).
- 14 routes parse input with zod; 21 do not.
- 9 routes invoke an LLM: `appointment/scheduler`, `chat`, `chatbot/chat`, `ocr`, `summaries`, `translate`, `triage`, `v1/structure`, `voice/session` (voice not counted here but yes).
- 8 routes have no `try/catch`: `api-keys`, `education`, `meds`, `providers`, `reports/save`, `reports/[id]/fhir`, `settings`, `share/[token]`.

## Pages (22 total)

See [ROUTES.md](ROUTES.md) for the API side. 21 of 22 live under Clerk protection through middleware; the marketing + auth pages are public by design; `/pricing` is the authenticated purchase page (redirects signed-out visitors to `/login?redirect_url=/pricing` and is **intentionally** out of the middleware-protected set per its design note).

## Models (15) and external processors (transitional)

- `src/models/*`: apiKey, appointment, conversation, educationCard, labBrand, labResult, medication, provider, report, reportQuota, subscription, userPreference, vaultShare, report* (15).
- Mistral OCR (`src/lib/ocr.ts`): transitional — all OCR still transits a third party.
- AI provider (`src/lib/llm.ts`): Groq or Ollama depending on `AI_PROVIDER`. Groq is still the dominant provider on PHI paths (N1 territory for P3).
- Cloudinary (`src/lib/cloudinary.ts`): transitional PHI upload storage. Fixture build writes to `.local-fixtures/` instead when enabled.
- Cloudflare Workers voice agent: Agents + `@cloudflare/voice` + Workers AI STT/LLM. Spoken answers determined in `onTurn` via `generateVoiceAnswer`, now gated by `src/voice-safety.ts`.
- Stripe for billing (webhook signature verified when present).

## Data flow at a high level

1. **Upload** (`/api/upload` or `/api/reports/ingest`): bytes → (transitional vendor / fixture disk) → Mistral OCR → Groq extraction into `labs.ts` → `normalizeLabs` → report persisted via Mongoose, scoped to `userId` hand-rolled at the call site.
2. **Summary**: `summarizeReport` (Groq or Ollama) → disclaimer appended (just enforced) → persisted on the report.
3. **Read**: per-page + per-route queries referencing `userId`. No repository layer.
4. **Share**: `/api/share` creates a `vaultShare` token; `/api/share/[token]` reads it unauthenticated by design (the token is the secret).
5. **Voice**: Clerk token → Next mints a voice capability → Worker ( Agents / Cloudflare Voice) reads patient context via the protected `voice/context` route → Workers AI STT then LLM in `onTurn` → safety wrap before TTS.
6. **Audit**: append-only hash-chain audit (`src/lib/audit.ts` ≈ 4 KB) exists at the route layer — not yet consumed by every write (P5/P11 work).

## Things I must not break (Non-Negotiables, playbook §1)

Reference: MEDICLARITY_BUILD_PLAYBOOK §1. The single most dangerous files are `reports/ingest` and `chatbot/chat`, where AI output meets a patient-facing result. Any change there has to keep the conservative-disclaimer + never-reassure guarantees encoded in `report-summary.ts`, `chat-safety.ts`, `record-chat.ts`, and (now) `triage.ts` / `voice-safety.ts`.

## Open architectural risks

1. Middleware is still the outer gate on all client pages — with the server layout now double-gating, but middleware's own regressions surface as silent openings. (ADR-0006's hooks test covers the absence of _bypasses_ from code, not endpoint poison.)
2. 26 direct model imports ⇒ tenant isolation is by-convention only. P2 must land.
3. Node 24 (`node:24`) but Cloudflare runtime constraints (no Node APIs in edge builds) is what made scripts/production-boot.ts necessary.
4. Local-dev default provider is Groq; PHI boundary not enforced through types.

(Reviewed during T0.10 audit pass; T0.11-doc baseline.)
