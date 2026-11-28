import datetime as dt
import json
import unittest
import ssl
import urllib.error
from unittest.mock import Mock
from mint_token import token_request, mint, safe_failure, copy_token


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
        self.assertEqual(request.full_url, "https://generativelanguage.googleapis.com/v1alpha/auth_tokens")
        self.assertNotIn("liveConnectConstraints", body)
        self.assertEqual(body["fieldMask"], "model,generationConfig.responseModalities")
        self.assertEqual(body["bidiGenerateContentSetup"]["generationConfig"], {"responseModalities": ["AUDIO"]})
        self.assertEqual(body["uses"], 1)
        self.assertEqual(body["newSessionExpireTime"], "2026-11-28T00:01:00Z")
        self.assertEqual(body["expireTime"], "2026-11-28T00:10:00Z")
        self.assertEqual(body["bidiGenerateContentSetup"]["model"], "models/gemini-3.8-live")
        self.assertNotIn("test-placeholder", request.full_url)
        self.assertNotIn("test-placeholder", request.data.decode())

    def test_only_returns_ephemeral_token(self):
        self.assertEqual(mint("placeholder", "gemini-3.8-live", lambda *a, **k: Response({"name": "auth_tokens/test"})), "auth_tokens/test")
        for invalid in [{}, {"name": "permanent-key"}, {"name": None}]:
            with self.assertRaises(ValueError):
                mint("placeholder", "gemini-3.8-live", lambda *a, **k: Response(invalid))

    def test_rejects_invalid_model(self):
        with self.assertRaises(ValueError): token_request("placeholder", "models/wrong")

    def test_error_diagnostics_never_echo_credentials(self):
        secret = "fake-private-value-must-not-appear"
        for code in [400, 401, 403, 404, 429, 500]:
            error = urllib.error.HTTPError("https://example.invalid/" + secret, code, secret, {}, None)
            message = safe_failure(error)
            self.assertIn("HTTP " + str(code), message)
            self.assertNotIn(secret, message)
        for error in [ValueError(secret), RuntimeError(secret), urllib.error.URLError(secret)]:
            self.assertNotIn(secret, safe_failure(error))
        tls = urllib.error.URLError(ssl.SSLCertVerificationError(1, secret))
        self.assertIn("certificate verification", safe_failure(tls))
        self.assertNotIn(secret, safe_failure(tls))

    def test_clipboard_copies_without_printing(self):
        runner = Mock()
        copy_token("auth_tokens/test", runner)
        args, kwargs = runner.call_args
        self.assertEqual(args[0], ["/usr/bin/pbcopy"])
        self.assertEqual(kwargs["input"], b"auth_tokens/test")
        self.assertTrue(kwargs["check"])
        self.assertIn("stderr", kwargs)


if __name__ == "__main__": unittest.main()
