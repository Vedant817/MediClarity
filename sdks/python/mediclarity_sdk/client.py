"""Zero-dependency Python SDK for the MediClarity Lab API (P7 T7.8)."""

from __future__ import annotations

import hashlib
import hmac
import json
import re
import time
import urllib.error
import urllib.parse
import urllib.request
from typing import Any, Optional


class MediClarityApiError(Exception):
    def __init__(self, status: int, message: str, body: Any = None) -> None:
        super().__init__(message)
        self.status = status
        self.body = body


class MediClarityClient:
    def __init__(self, base_url: str, api_key: str, timeout_seconds: float = 30.0) -> None:
        if not base_url:
            raise ValueError("base_url is required")
        if not api_key:
            raise ValueError("api_key is required")
        parsed = urllib.parse.urlparse(base_url)
        is_local = parsed.hostname in ("localhost", "127.0.0.1")
        if parsed.scheme != "https" and not (is_local and parsed.scheme == "http"):
            raise ValueError("base_url must use HTTPS outside localhost")
        self.base_url = base_url.rstrip("/")
        self.api_key = api_key
        self.timeout_seconds = timeout_seconds

    def _request(
        self,
        method: str,
        path: str,
        payload: Optional[dict[str, Any]] = None,
        idempotency_key: Optional[str] = None,
    ) -> dict[str, Any]:
        headers = {"x-api-key": self.api_key}
        data = None
        if payload is not None:
            headers["content-type"] = "application/json"
            data = json.dumps(payload).encode("utf-8")
        if idempotency_key:
            headers["idempotency-key"] = idempotency_key
        req = urllib.request.Request(
            f"{self.base_url}{path}", data=data, headers=headers, method=method
        )
        try:
            with urllib.request.urlopen(req, timeout=self.timeout_seconds) as resp:
                return json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as err:
            raw = err.read().decode("utf-8", errors="replace")
            try:
                body = json.loads(raw)
                msg = body.get("error") if isinstance(body, dict) else raw
            except json.JSONDecodeError:
                body = raw
                msg = f"MediClarity API error ({err.code})"
            raise MediClarityApiError(err.code, str(msg), body) from err

    def structure(
        self,
        document_url: str,
        *,
        source_lab: Optional[str] = None,
        source_country: Optional[str] = None,
        report_date: Optional[str] = None,
        idempotency_key: Optional[str] = None,
    ) -> dict[str, Any]:
        payload: dict[str, Any] = {"documentUrl": document_url}
        if source_lab is not None:
            payload["sourceLab"] = source_lab
        if source_country is not None:
            payload["sourceCountry"] = source_country
        if report_date is not None:
            payload["reportDate"] = report_date
        return self._request("POST", "/api/v1/structure", payload, idempotency_key)

    def create_job(
        self,
        document_url: str,
        *,
        callback_url: Optional[str] = None,
        source_lab: Optional[str] = None,
        source_country: Optional[str] = None,
        report_date: Optional[str] = None,
        idempotency_key: Optional[str] = None,
    ) -> dict[str, Any]:
        payload: dict[str, Any] = {"documentUrl": document_url}
        if callback_url is not None:
            payload["callbackUrl"] = callback_url
        if source_lab is not None:
            payload["sourceLab"] = source_lab
        if source_country is not None:
            payload["sourceCountry"] = source_country
        if report_date is not None:
            payload["reportDate"] = report_date
        return self._request("POST", "/api/v1/jobs", payload, idempotency_key)

    def get_job(self, job_id: str) -> dict[str, Any]:
        if not job_id or not re.fullmatch(r"[A-Za-z0-9_-]+", job_id):
            raise ValueError("Invalid job_id")
        return self._request("GET", f"/api/v1/jobs/{urllib.parse.quote(job_id, safe='')}")


def verify_webhook_signature(
    raw_body: str,
    signature_header: Optional[str],
    timestamp_header: Optional[str],
    secret: str,
    *,
    max_skew_seconds: int = 300,
    now_seconds: Optional[int] = None,
) -> bool:
    if not signature_header or not timestamp_header or not secret:
        return False
    if not re.fullmatch(r"\d{10}", timestamp_header):
        return False
    now = int(time.time()) if now_seconds is None else now_seconds
    if abs(now - int(timestamp_header)) > max_skew_seconds:
        return False
    match = re.fullmatch(r"sha256=([a-f0-9]{64})", signature_header.strip())
    if not match:
        return False
    expected = hmac.new(
        secret.encode("utf-8"),
        f"{timestamp_header}.{raw_body}".encode("utf-8"),
        hashlib.sha256,
    ).hexdigest()
    return hmac.compare_digest(match.group(1), expected)
