# MediClarity agent notes

This repository is built by an autonomous Orchestrator agent. **Read `MEDICLARITY_BUILD_PLAYBOOK.md` end to end before you change anything.** It is the authoritative build plan: phases P0–P13, the Non-Negotiables (§1), the Operating Contract (§3), task specs (§8), and the appendices. `docs/agent/PROGRESS.md` is the task ledger and the source of truth for status; `docs/agent/FINDINGS.md` holds verifier findings; `docs/agent/HUMAN_ACTIONS.md` is the escalation queue. Decisions live in `docs/adr/`.

Precedence when instructions conflict: playbook §1 Non-Negotiables > §3 Operating Contract > phase tasks > this file > `README.md`.

## What this product is

MediClarity is health-information software: it explains lab documents and tracks values over time. It is **not** a diagnostic, prescribing, dosing, triage, or emergency service, and no agent may make it one.

## Current stack

Next.js 15, React 19, Clerk, MongoDB/Mongoose, Cloudinary (transitional PHI storage), Mistral OCR (transitional), self-hosted OpenAI-compatible gateway (`AI_PROVIDER=gateway`, default) or opt-in Groq (`ADR-0045` double opt-in with automatic PII scrubbing; Ollama removed in `ADR-0046`), Stripe, Cloudflare Workers voice agent. Gemini, Pinecone, LangGraph, Ollama, and blockchain are not part of the runtime. Target architecture (§5.2 of the playbook) adds Valkey/BullMQ, self-hosted open-weight inference behind a gateway, S3-compatible India-region storage, envelope encryption with per-tenant DEKs, and an append-only hash-chained audit log.

## Safety while editing (non-negotiable)

- Derive identity server-side (Clerk `auth()` or its replacement). **Never trust a client-supplied `userId`, `orgId`, or `role`.**
- **Never diagnose, prescribe, dose, or triage to a disease.** The product explains documents and tracks values; it says "you have X" never.
- **Never invent reference ranges** — ranges come only from the source document, otherwise the flag is `unknown` / "not provided by the lab". **Never invent LOINC codes** — codes come only from the curated, reviewed table; unknown analytes get a local code plus provenance.
- Every patient-facing AI surface (summary, chat, voice, share page, doctor packet, WhatsApp, emails, PDFs, API docs) keeps the information-only disclaimer.
- Never commit or log `.env`, `.dev.vars`, real patient documents, OCR dumps, PHI, secrets, or `sample-reports/*.pdf`. Gitleaks gates this from CI and pre-commit once T0.4/T0.5 land; until then, verify your own diff before every commit.
- Critical values and red-flag symptoms always produce conservative "contact your doctor / emergency services (112 in India)" copy, never reassurance.

## Out of scope (permanent)

Diagnosis, prescribing, dosing, triage-to-disease, e-prescribing, and emergency dispatch are out of scope and stay out. P10 expansion features in the playbook (wearables, voice GA, WhatsApp, mobile app, clinician view, referral directory, insurance document structuring, and the like), along with any other new user-facing feature, are in scope only when built non-diagnostically, behind flags, with disclaimers, verifier sign-off, and eval coverage. Predictive trend insights may ship descriptive-only; the Product/Clinical Verifier may veto anything interpretive. Ideas not listed in the playbook require an ADR before any work starts.

## Local workflow

- Gates before every commit: `npm run lint && npm run typecheck && npm test` (plus `npm run build` when routes/pages/config change, and `npm run voice:test && npm run voice:typecheck` when `cloudflare/voice-agent/**` changes).
- If `node_modules` is missing: `npm ci --legacy-peer-deps` (the README documents the `npm install --legacy-peer-deps` form; both take the same flag while the LangChain peer range requires it).
- Git discipline: one branch per phase, one per task, `--no-ff` merges, Conventional Commits with `Refs: T<n>.<m>`. Details in `docs/adr/0001-branching-model.md`.
- Escalate to the human (via `docs/agent/HUMAN_ACTIONS.md`) only for real money, legal/compliance sign-off, real credentials or secrets, production deploys that process real PHI, and external communications. Everything else is a reversible decision: make it and record an ADR.
