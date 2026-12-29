# Core wedge inventory (ADR-0016)

The fundable core path, in order. Everything not listed here is secondary
and flag-gated (`src/lib/features.ts`); the wedge itself is never gated.

## Wedge (never flag-gated)

| Step                                      | Surface                                                                                                                                                                 | Notes                                                                    |
| ----------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| Upload messy Indian lab PDF/photo         | `POST /api/reports/ingest`, `/api/upload`                                                                                                                               | pdf.js text layer in-house first; OCR fallback behind provider interface |
| Accurate source-linked structured results | extraction (self-hosted OpenAI-compatible gateway default, or opt-in Groq per `ADR-0045`; Ollama removed per `ADR-0046`) + curated analyte mapper + printed-range flags | every value traces to the printed row; no invented ranges/codes (N2/N3)  |
| Trends over time                          | trends series + delta view, chronic panels                                                                                                                              | series identity = analyte + unit + code, report-date ordered             |
| Share / doctor packet                     | expiring share links, printable packet, lab branding (`/api/lab-brand`, `/api/lab-brand/logo`, `/api/share/[token]/logo`)                                               | narrow projection, no owner ids/URLs; branding not flag-gated            |
| Monetization                              | paywall after report #2 (`402` + preview), Pro entitlements                                                                                                             | trends/share unlock with Pro                                             |
| Retention loop                            | chronic retest reminders (thyroid, HbA1c, lipids, B12/D, CBC, kidney/liver)                                                                                             | stored always; email delivery behind HA-009                              |

## Secondary (flag-gated, default on)

| Flag                   | Surfaces                                                                                                                                 | Off-switch effect                                          |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| `FEATURE_VOICE`        | `/api/voice/session`, `/api/voice/context`, `/api/voice/usage` (+ Cloudflare worker)                                                     | 404 feature_disabled; worker winds down in-flight sessions |
| `FEATURE_VOICE_VISION` | `/api/voice/vision`, `/api/voice/transcribe` (also gated by `FEATURE_VOICE`)                                                             | 404 feature_disabled                                       |
| `FEATURE_APPOINTMENTS` | `/api/appointments`, `/api/appointment/scheduler(+history)`                                                                              | 404                                                        |
| `FEATURE_MEDICATIONS`  | `/api/meds`, `/api/meds/interactions`, `/api/education` (+ enrichment: ingest post-response via `after()`, summaries flag-gated on-path) | 404                                                        |
| `FEATURE_RECORD_CHAT`  | `/api/chat`, `/api/chatbot/*`                                                                                                            | 404                                                        |
| `FEATURE_LAB_API`      | `/api/v1/structure`, `/api/v1/jobs`, `/api/v1/jobs/[id]`, `/api/v1/hl7`, `/api/api-keys` (`/api/v1/openapi.json` stays public)           | 404                                                        |

## Rules for new features

1. Declare wedge or secondary in the feature's ADR before building.
2. Secondary features ship with a flag (default on) and a gate test.
3. A secondary feature may not add latency, bundle weight, or failure
   modes to the wedge path (ingest/trends/share) — measured in its bench.
