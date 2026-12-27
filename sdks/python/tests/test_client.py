import hashlib
import hmac
import sys
import time
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from mediclarity_sdk import MediClarityClient, verify_webhook_signature


class TestMediClaritySdk(unittest.TestCase):
    def test_rejects_insecure_remote_url(self) -> None:
        with self.assertRaises(ValueError):
            MediClarityClient("http://api.example.com", "mc_test_123")
        client = MediClarityClient("http://127.0.0.1:3000", "mc_test_123")
        self.assertEqual(client.base_url, "http://127.0.0.1:3000")

    def test_webhook_signature_round_trip(self) -> None:
        secret = "test-webhook-secret"
        ts = str(int(time.time()))
        body = '{"jobId":"abc","status":"completed"}'
        sig = hmac.new(secret.encode(), f"{ts}.{body}".encode(), hashlib.sha256).hexdigest()
        self.assertTrue(verify_webhook_signature(body, f"sha256={sig}", ts, secret))
        self.assertFalse(verify_webhook_signature(body + " ", f"sha256={sig}", ts, secret))
        self.assertFalse(verify_webhook_signature(body, f"sha256={sig}", "1000000000", secret))
        self.assertFalse(verify_webhook_signature(body, "bad", ts, secret))


if __name__ == "__main__":
    unittest.main()
