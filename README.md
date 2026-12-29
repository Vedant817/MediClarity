# MediClarity

MediClarity turns lab PDFs and phone photos into source-linked, comparable lab rows. The consumer product adds explanations, trends, expiring doctor/family shares, medication extraction, education, and conservative care direction. The Lab plan exposes the same OCR → normalized JSON → FHIR-shaped Observation pipeline through an API.

This is health-information software, not a diagnostic or emergency service. Candidate aliases and LOINC mappings require clinical validation.

## What is implemented

Plan gates match `src/config/product.ts` and `src/lib/entitlements.ts`. Free accounts get three reports per month plus summaries and Q&A. Pro ($19/mo) unlocks the longitudinal record. Lab API ($99/mo + $0.05/report) adds keyed API access and share-link branding.

### Health record

| Capability               | Where                                                     | Notes                                                                                                                                    |
| ------------------------ | --------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| Upload PDF or photo      | `/dashboard/upload`                                       | Cloudinary storage, Mistral OCR, structured lab extraction, summary, meds, education cards                                               |
| Patient-friendly summary | Report dialog on `/dashboard/reports`                     | Open-weight LLM via self-hosted gateway or opt-in Groq; never diagnoses                                                                  |
| Structured lab rows      | Report dialog, `/dashboard/trends`                        | Test, value, unit, source reference range, flag, optional LOINC                                                                          |
| Lab trends               | `/dashboard/trends`                                       | Pro/Lab. Line charts against each test’s own range; abnormal values highlighted                                                          |
| 3D Explain               | Report dialog → Visualize tab; also on public share pages | Pro/Lab. Nine released models, three written guides, selectable anatomy, red-flag copy and optional Hindi captions. See `ATTRIBUTION.md` |
| Record chat              | `/dashboard/chat`                                         | Answers only from the signed-in user’s reports and labs                                                                                  |
| Translation + read-aloud | Report dialog                                             | Summaries in English, Hindi, Punjabi, Spanish, Arabic, Portuguese, French. Playback uses the device’s `speechSynthesis` voices           |
| Health dashboard         | `/dashboard`                                              | Recent reports, upcoming appointments, latest abnormal labs, medication count, monthly quota                                             |
| Profile                  | `/dashboard/profile`                                      | Account snapshot of the same record                                                                                                      |

### Care

| Capability      | Where                     | Notes                                                                                                                                                                                                               |
| --------------- | ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Voice assistant | `/dashboard/voice`        | Talk through the record in 10 Indian languages. Next.js issues a short-lived capability; the Cloudflare Worker runs hybrid STT (Nova-3 for English and Hindi, Whisper otherwise) → Llama → device TTS with barge-in |
| Medications     | `/dashboard/meds`         | Pro/Lab. Extracted from reports plus manual entries; OpenFDA label scan for pharmacist-review combination flags                                                                                                     |
| Care direction  | `/dashboard/triage`       | Pro/Lab. Symptom list → urgency, timeframe, specialist, red flags. Not a diagnosis                                                                                                                                  |
| Appointments    | `/dashboard/appointments` | Real slots from the Provider collection, reminders, attended outcomes on the timeline, AI scheduler chat                                                                                                            |
| Learn           | `/dashboard/learn`        | Pro/Lab. Short explainers generated from findings in the user’s own reports                                                                                                                                         |

### Share and Lab API

| Capability           | Where                                           | Notes                                                                                                  |
| -------------------- | ----------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| Expiring share links | `/dashboard/reports` → Share                    | Pro/Lab. Token URL works without login (`/share/[token]`), WhatsApp text, audit log, TTL               |
| Doctor packet PDF    | Report dialog                                   | Abnormal labs + summary + questions (jsPDF)                                                            |
| FHIR export          | Report dialog                                   | Observation JSON for that report                                                                       |
| Lab Structure API    | `/dashboard/api-keys`, `POST /api/v1/structure` | Lab plan. `x-api-key`, public `documentUrl` → labs + FHIR + summary. 10 req/min                        |
| Lab branding         | `/dashboard/lab-brand`                          | Lab plan. Organization name, logo, accent color on public share pages. Custom domains are not included |
| Billing              | `/pricing`, Settings                            | Stripe Checkout, customer portal, metered Lab usage                                                    |

### Account

| Capability   | Where                            | Notes                                                                         |
| ------------ | -------------------------------- | ----------------------------------------------------------------------------- |
| Settings     | `/dashboard/settings`            | Voice/summary language, region profile, date format, plan and quota, sign out |
| Auth         | `/login`, `/signup`              | Clerk                                                                         |
| Legal drafts | `/privacy`, `/terms`, `/contact` | Launch drafts, not certification                                              |

Marketing pages (`/`, `/pricing`) describe the same catalog. Coming-soon cards (wearables, predictive analytics, e-prescribing, custom telehealth video, emergency response) are **not** implemented. See `AGENTS.md` for the permanent exclusions versus the gated-in-scope rule for future work.

## Stack

- Next.js 15, React 19, Clerk, MongoDB/Mongoose
- Cloudinary document storage and Mistral OCR
- Self-hosted OpenAI-compatible gateway by default (`AI_PROVIDER=gateway`), or opt-in Groq (`ADR-0045` pre-release mode with PII scrubbing)
- Stripe subscriptions and metered Lab API usage
- Cloudflare Agents, Durable Objects, Workers AI, and `@cloudflare/voice` for the patient voice channel
- Three.js / React Three Fiber for 3D Explain (`public/models/`, Human Reference Atlas, see `ATTRIBUTION.md`)

The prior Gemini, Pinecone, and LangGraph paths have been removed from runtime dependencies.

## Repository layout

Full guide: [`docs/architecture/REPOSITORY_STRUCTURE.md`](docs/architecture/REPOSITORY_STRUCTURE.md).

```
src/app/(app)/dashboard/   Patient app routes
src/app/api/               Next.js route handlers
src/server/                Crypto, repositories, LLM gateway, OCR, scale, egress guard
src/lib/                   Domain logic (extraction, entitlements, FHIR, share, OCR, LLM)
src/models/                Mongoose schemas (access via src/server/repositories/)
cloudflare/voice-agent/    Isolated Cloudflare voice Worker
services/                  Standalone Python OCR services (ocr-docling/, ocr-paddleocr/)
sdks/                      TypeScript and Python Lab API SDKs
deploy/                    Docker Compose, Kubernetes manifests, env examples, observability
config/                    Declarative routing config (llm-routes.yaml)
eval/                      Gold/held-out evaluation harness (private/ gitignored)
ml/                        Optional extraction LoRA starting point (not deployed)
sample-reports/            Fixture index only; PDFs are local and gitignored
scripts/                   Organized by domain (agent/, benchmarks/, dev/, migrations/, ops/, security/, seed/, account/, company/)
tests/                     Unit, property, integration, security, e2e, and benchmark suites
docs/                      ADRs, architecture, compliance, security, design, runbooks, agent ledger
```

## For agents

This repo is built by an autonomous Orchestrator agent under `MEDICLARITY_BUILD_PLAYBOOK.md`.

1. Read the **playbook** end to end first, then `AGENTS.md`, then this file. Precedence: playbook §1 Non-Negotiables > §3 Operating Contract > phase tasks > `AGENTS.md` > this README.
2. Pick up work from `docs/agent/PROGRESS.md` (the ledger) — do not redo finished tasks. Findings live in `docs/agent/FINDINGS.md`; human-only escalations in `docs/agent/HUMAN_ACTIONS.md`.
3. Non-negotiables while editing: derive identity server-side (never trust a client-supplied `userId`/`orgId`); never diagnose, prescribe, dose, or triage; never invent reference ranges or LOINC codes (fail closed); keep the information-only disclaimer on every patient-facing AI surface; PHI goes only to processors allowed by the Data Flow Policy; critical values and red flags get conservative "contact your doctor / emergency services (112 in India)" copy, never reassurance; never commit or log PHI, secrets, `.env`, or `sample-reports/*.pdf`; keep tests, typecheck, lint, and build green on every commit.
4. Gates: `npm run lint && npm run typecheck && npm test`, plus `npm run build` when routes/pages/config change and `npm run voice:test && npm run voice:typecheck` when `cloudflare/voice-agent/**` changes.
5. Escalate to the human (via `docs/agent/HUMAN_ACTIONS.md`) only for real money, legal/compliance sign-off, real credentials or secrets, production deploys that process real PHI, and external communications. Everything else is a reversible decision — make it, record an ADR in `docs/adr/`, and move on.

## Local files that are not in git

Copy or generate these after clone. Templates that **are** committed show what is required.

| Local file                                         | Create from                                | Required for                    |
| -------------------------------------------------- | ------------------------------------------ | ------------------------------- |
| `.env`                                             | `.env.example`                             | Next.js app                     |
| `cloudflare/voice-agent/.dev.vars`                 | `cloudflare/voice-agent/.dev.vars.example` | Voice worker locally            |
| `cloudflare/voice-agent/worker-configuration.d.ts` | `npm run cf-typegen` in that folder        | Worker `typecheck`              |
| `sample-reports/*.pdf`                             | See `sample-reports/README.md`             | Optional click-through fixtures |
| `ml/data/`, `ml/outputs/`                          | Your own de-identified JSONL               | Optional fine-tune track        |

Do not commit `.env`, `.dev.vars`, real patient documents, OCR dumps, Playwright screenshots, or `sample-reports/*.pdf`. Rotate any credential that has ever appeared in Git history; ignoring the file does not invalidate an exposed key.

## Local setup

1. Copy `.env.example` to `.env` and configure Clerk, MongoDB, Cloudinary, Mistral, and either a self-hosted gateway (`AI_PROVIDER=gateway`) or opt-in Groq (`AI_PROVIDER=groq`, `ALLOW_HOSTED_PHI_LLM=true`). Set `AUDIT_HASH_SECRET` to a long random value.
2. Node: use Node 24 (`.nvmrc`). Minimum supported is Node 22.13.1; the `test` script passes `--experimental-strip-types` so the tests' direct `.ts` imports run on both lines. Install with `npm install --legacy-peer-deps` while the current LangChain peer range requires it.
3. Optional, once per clone: `git config blame.ignoreRevsFile .git-blame-ignore-revs` so the T0.3 Prettier reformatting commits are skipped by `git blame`. Formatting check: `npx prettier --check .`.
4. Run `npm run dev`.
5. Optional appointments: set `ALLOW_DEVELOPMENT_FIXTURES=true` (never in production) and seed providers with `npx tsx scripts/seed/physicians.ts`.
6. Optional 3D refresh: `node scripts/dev/fetch-anatomy-models.mjs` (meshes are already vendored under `public/models/`).

Git hooks install automatically through `npm ci --legacy-peer-deps` (`prepare` runs Husky). After a dependencies-only installation that disabled lifecycle scripts, run `npm run prepare` once. Verify activation with `npm run hooks:doctor` (exit 0 means hooks are live); checking `git config --get core.hooksPath` alone is not enough, because the path is set even when the directory is missing.

**Linked worktrees need their own activation.** `.husky/_` is generated, not committed, so a `git worktree add` checkout runs _no_ hooks until you install or run `npm run prepare` once inside it. The repo uses one branch per task and parallel builder worktrees, so run `npm ci --legacy-peer-deps` (or `npm run prepare`) in each new worktree before committing there, and confirm with `npm run hooks:doctor`.

Install gitleaks before committing: Windows `winget install Gitleaks.Gitleaks`, macOS `brew install gitleaks`, or download a matching binary from the [official releases](https://github.com/gitleaks/gitleaks/releases) and verify its published checksum on Linux. Check with `gitleaks version`. Pre-commit scans staged changes with redacted output, runs ESLint/Prettier on staged files, then typecheck and tests. A missing local scanner produces a loud warning; scanner failures block the commit, and CI requires the scanner. Never treat the warning as proof that secrets were scanned.

Commit messages must use Conventional Commits, for example `feat(labs): preserve the printed unit`, with `Refs: T<n>.<m>` in the body. The playbook's `merge` and `security` types are supported. Pre-push runs the build. Local hooks supplement the independent CI checks; they do not establish hosted CI or production acceptance.

## Patient voice agent

The voice channel is intentionally split across two runtimes:

- Next.js authenticates the signed-in patient with Clerk and builds a minimum-necessary snapshot from MongoDB.
- `cloudflare/voice-agent` runs the real-time STT → Llama → TTS pipeline in a per-session Durable Object. Cloudflare's voice client stops playback and aborts the active generation when the patient interrupts.

Generate two different random secrets of at least 32 bytes. Put the same values in the Next.js environment and in the Worker using `wrangler secret put`:

```powershell
cd cloudflare/voice-agent
npm install --legacy-peer-deps
npx wrangler secret put VOICE_CAPABILITY_SECRET
npx wrangler secret put VOICE_SERVICE_SECRET
npm run cf-typegen
npm run deploy
```

Set `NEXT_ORIGIN` and `ALLOWED_ORIGIN` in `cloudflare/voice-agent/wrangler.jsonc` to the deployed HTTPS Next.js origin. Then set `CLOUDFLARE_VOICE_WORKER_URL` in Next.js to the deployed Worker origin. The value must be an origin such as `https://mediclarity-voice-agent.example.workers.dev`, without an `/agents` path.

For local development, use the same secrets in `.env` and `cloudflare/voice-agent/.dev.vars`, keep both configured origins on `http://localhost:3000`, and run the Next.js and Worker development commands in separate terminals. Microphone capture requires localhost or HTTPS.

Start the Worker with `npm run voice:dev` from the repository root (or `npm run dev` inside `cloudflare/voice-agent`). Do not add `--local`: speech recognition and response generation use the remote Workers AI binding while the Worker and Durable Object remain local.

The Worker persists transcript messages in its Durable Object SQLite database. Raw microphone audio is not intentionally stored by this application. Before production use, define retention/deletion policy and confirm contractual, residency, and healthcare-data requirements for every configured vendor.

Full Worker notes: `cloudflare/voice-agent/README.md`.

## Billing setup

Create these Stripe resources and copy their identifiers into `.env`:

- recurring Pro price: $19/month
- recurring Lab base price: $99/month
- recurring metered usage price: $0.05/unit
- meter event name: `lab_report_processed`
- webhook for checkout completion and subscription create/update/delete events (`/api/webhooks/stripe`)
- customer portal configuration

The server maps the allowed plan name to environment-owned price IDs. Clients cannot submit arbitrary prices.

## Lab Structure API

Lab-plan keys are created in `/dashboard/api-keys`. Authenticate with the header, not a Clerk session:

```http
POST /api/v1/structure
Content-Type: application/json
x-api-key: <secret>

{
  "documentUrl": "https://example.com/report.pdf",
  "sourceLab": "Optional lab name",
  "sourceCountry": "IN",
  "reportDate": "2026-06-10"
}
```

Success returns `{ labs, fhir, summary, provenance, usageEventId }`. Missing or invalid keys return 401; over the per-minute limit returns 429. Document URLs must be public HTTPS and are checked against private-network addresses.

## 3D Explain

Choose a report topic or explore an organ manually. The viewer uses gold for an explicit report term and teal for a part you choose. Use **Context** to see surrounding anatomy, **Isolate** to inspect the part alone, and **Reference** for the unmarked model. Colors do not indicate disease or severity. Lab values alone never select a specific part. Shared pages use whole-organ context. See [ADR-0048](docs/adr/0048-evidence-linked-anatomy.md) for the automatic guidance switch and limits.

Interactive organ meshes are educational illustrations, not patient anatomy. Heart, lung, kidney, liver, intestine, pancreas, brain, bladder, and spleen come from the Human Reference Atlas 3D Reference Object Library (CC-BY 4.0). Stomach, nose/sinuses and thyroid have written guides. The three Z-Anatomy models stay outside the release pending HA-023 and HA-024. See [local review instructions](docs/clinical/ANATOMY_REVIEW.md). See [coverage and expansion options](docs/clinical/ANATOMY_COVERAGE.md).

## Fine-tune track

`ml/` is a reproducible starting point for a lab-extraction LoRA. No production route points at an unvalidated fine-tuned endpoint. Self-hosted gateway / opt-in Groq remain the runtime providers until an owner configures and approves one. See `ml/README.md` before preparing any data.

## Verification

```powershell
npm test
npm run typecheck
npm run lint
npm audit --omit=dev
npm run build
```

Voice Worker:

```powershell
npm run voice:test
npm run voice:typecheck
```

Live end-to-end acceptance additionally requires real Clerk sessions, a reachable MongoDB deployment, service credentials, Stripe test products/webhooks, and representative consented lab fixtures. Synthetic PDFs, if you generate them, belong in `sample-reports/` on your machine only.

## Important operating limits

- Source-lab reference intervals are authoritative; the app does not invent regional clinical ranges.
- General Lab API URLs are checked against private-network addresses, but production deployments should also enforce outbound network policy to close DNS-rebinding and redirect risks.
- Privacy/terms pages are transparent launch drafts, not legal or regulatory certification.
- Custom domains, e-prescribing, wearables, predictive analytics, custom telehealth video, and emergency response are not active capabilities.
- Source: `AGENTS.md` — permanent exclusions are diagnosis, prescribing, dosing, triage-to-disease, e-prescribing, and emergency dispatch; expansion features ship only non-diagnostically, behind flags, with disclaimers and verifier sign-off.
- Read-aloud depends on voices installed on the user’s device; there is no server TTS fallback yet.

## Test suites

| Command                    | What it covers                                                                       | Needs                                                |
| -------------------------- | ------------------------------------------------------------------------------------ | ---------------------------------------------------- |
| `npm test`                 | Unit tests (pure functions, safety rules, contract tests)                            | nothing beyond `npm ci`                              |
| `npm run test:integration` | Route handlers against a real MongoDB, with identity mocked server-side              | downloads a `mongod` binary on first run             |
| `npm run test:e2e`         | Browser tests (landing page, and the authenticated surfaces where credentials allow) | `npm run e2e:install` once, then a Chromium download |
| `npm run coverage`         | Line/branch/function coverage report; no threshold is enforced yet                   | nothing                                              |
| `npm run deps:check`       | Unused, undeclared, and unresolved dependencies (knip)                               | nothing                                              |

The e2e suite runs against `next dev` and needs real Clerk credentials. T0.9 originally
shipped a configuration flag that replaced Clerk middleware with a pass-through;
the Technical Verifier showed it could be switched on in a production build with
one environment variable, so it was removed rather than hardened. Every spec
skips without credentials, and `tests/e2e/bypass-safety.test.mjs` pins the
absence of any such flag so it cannot come back quietly.

Surfaces that need a live Clerk handshake (pricing, sign-in, upload to result)
skip themselves unless `E2E_CLERK_AVAILABLE=1` is set, because CI has no real
Clerk credentials. Those tests are tracked as a human action rather than
silently reported as passing.
