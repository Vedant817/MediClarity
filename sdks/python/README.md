# `mediclarity-sdk` (Python)

Zero-dependency Python client (stdlib only) for the MediClarity Lab API (`POST /api/v1/structure`, `POST /api/v1/jobs`, `GET /api/v1/jobs/{id}`) plus constant-time webhook signature verification.

> **Status:** Local package. Publishing to PyPI is a human action tracked in `docs/agent/HUMAN_ACTIONS.md` (`HA-022`).

## Requirements

- Python `>= 3.10`
- HTTPS `base_url` (HTTP is permitted only for `localhost` / `127.0.0.1` testing)

## Usage

```python
import os
from mediclarity_sdk import MediClarityClient, verify_webhook_signature

client = MediClarityClient(
    base_url="https://api.example.com",
    api_key=os.environ["MEDICLARITY_API_KEY"],
)

structured = client.structure(
    "https://storage.example.com/signed-report.pdf",
    source_lab="Example Diagnostics",
    source_country="IN",
    idempotency_key="req-2026-0001",
)

job = client.create_job(
    "https://storage.example.com/signed-report.pdf",
    callback_url="https://lab.example.com/webhooks/mediclarity",
    idempotency_key="job-2026-0001",
)

status = client.get_job(str(job["id"]))
```

## Webhook Verification

```python
ok = verify_webhook_signature(
    raw_body,
    headers.get("x-mediclarity-signature"),
    headers.get("x-mediclarity-timestamp"),
    os.environ["MEDICLARITY_WEBHOOK_SECRET"],
)
```

## Testing

```bash
python -m unittest discover -s sdks/python/tests
```

## Safety & Disclaimer

All AI-derived fields returned by the Lab API are for information only, not medical advice or diagnosis. Verify structured rows against the source document. Never hardcode API keys or log raw patient documents.
