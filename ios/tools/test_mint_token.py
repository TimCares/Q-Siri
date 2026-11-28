import datetime as dt
import json
import unittest
from mint_token import token_request, mint


class Response:
    def __init__(self, value): self.value = value
    def __enter__(self): return self
    def __exit__(self, *args): pass
    def read(self, limit): return json.dumps(self.value).encode()


class TokenTests(unittest.TestCase):
    def test_single_use_and_short_expiry(self):
        request = token_request("test-placeholder", "gemini-3.8-live", dt.datetime(2026, 11, 28, tzinfo=dt.timezone.utc))
        body = json.loads(request.data)
        self.assertEqual(request.method, "POST")
        self.assertEqual(body["uses"], 1)
        self.assertEqual(body["newSessionExpireTime"], "2026-11-28T00:01:00Z")
        self.assertEqual(body["expireTime"], "2026-11-28T00:10:00Z")
        self.assertEqual(body["liveConnectConstraints"]["model"], "models/gemini-3.8-live")
        self.assertNotIn("test-placeholder", request.full_url)
        self.assertNotIn("test-placeholder", request.data.decode())

    def test_only_returns_ephemeral_token(self):
        self.assertEqual(mint("placeholder", "gemini-3.8-live", lambda *a, **k: Response({"name": "auth_tokens/test"})), "auth_tokens/test")
        for invalid in [{}, {"name": "permanent-key"}, {"name": None}]:
            with self.assertRaises(ValueError):
                mint("placeholder", "gemini-3.8-live", lambda *a, **k: Response(invalid))

    def test_rejects_invalid_model(self):
        with self.assertRaises(ValueError): token_request("placeholder", "models/wrong")


if __name__ == "__main__": unittest.main()
