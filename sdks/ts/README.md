# `@mediclarity/sdk` (TypeScript)

Zero-dependency TypeScript client for the MediClarity Lab API (`POST /api/v1/structure`, `POST /api/v1/jobs`, `GET /api/v1/jobs/{id}`, `GET /api/v1/openapi.json`) plus constant-time webhook signature verification.

> **Status:** Private workspace package (`"private": true`). Publishing to npm is a human action tracked in `docs/agent/HUMAN_ACTIONS.md` (`HA-022`).

## Requirements

- Node.js `>= 22`
- HTTPS `baseUrl` (HTTP is permitted only for `localhost` / `127.0.0.1` testing)
- Server-derived API key (`x-api-key`)

## Usage

```ts
import { MediClarityClient, verifyWebhookSignature } from "@mediclarity/sdk";

const client = new MediClarityClient({
  baseUrl: "https://api.example.com",
  apiKey: process.env.MEDICLARITY_API_KEY!,
});

const structured = await client.structure({
  documentUrl: "https://storage.example.com/signed-report.pdf",
  sourceLab: "Example Diagnostics",
  sourceCountry: "IN",
  idempotencyKey: "req-2026-0001",
});

const job = await client.createJob({
  documentUrl: "https://storage.example.com/signed-report.pdf",
  callbackUrl: "https://lab.example.com/webhooks/mediclarity",
  idempotencyKey: "job-2026-0001",
});

const status = await client.getJob(String(job.id));
```

## Webhook Verification

Outbound callbacks carry `X-MediClarity-Signature: sha256=<hex>` computed over `<timestamp>.<rawBody>` and a 10-digit Unix timestamp header.

```ts
const ok = verifyWebhookSignature({
  rawBody,
  signatureHeader: req.headers.get("x-mediclarity-signature"),
  timestampHeader: req.headers.get("x-mediclarity-timestamp"),
  secret: process.env.MEDICLARITY_WEBHOOK_SECRET!,
});
```

## Safety & Disclaimer

All AI-derived fields returned by the Lab API are for information only, not medical advice or diagnosis. Verify structured rows against the source document. Never hardcode API keys or log raw patient documents.
