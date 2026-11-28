#!/usr/bin/env python3
"""Local, interactive session-token helper. Never stores or prints a permanent key."""
import argparse
import datetime as dt
import getpass
import json
import re
import subprocess
import sys
import ssl
import urllib.error
import urllib.request

# Ephemeral-token wire format follows googleapis/python-genai tokens.py and live.py.
# SDK liveConnectConstraints is not a REST field; it maps to bidiGenerateContentSetup.
ENDPOINT = "https://generativelanguage.googleapis.com/v1alpha/auth_tokens"


def token_request(key, model, now=None):
    if not re.fullmatch(r"[a-zA-Z0-9._-]+", model):
        raise ValueError("Invalid model name")
    now = now or dt.datetime.now(dt.timezone.utc)
    iso = lambda value: value.isoformat().replace("+00:00", "Z")
    body = {"uses": 1, "expireTime": iso(now + dt.timedelta(minutes=10)),
            "newSessionExpireTime": iso(now + dt.timedelta(seconds=60)),
            "bidiGenerateContentSetup": {"model": "models/" + model,
                                         "generationConfig": {"responseModalities": ["AUDIO"]}},
            "fieldMask": "model,generationConfig.responseModalities"}
    return urllib.request.Request(ENDPOINT, data=json.dumps(body).encode(),
                                  headers={"x-goog-api-key": key, "Content-Type": "application/json"},
                                  method="POST")


def mint(key, model, opener=urllib.request.urlopen):
    with opener(token_request(key, model), timeout=20) as response:
        result = json.loads(response.read(64 * 1024))
    name = result.get("name", "")
    if not isinstance(name, str) or not name.startswith("auth_tokens/"):
        raise ValueError("Invalid token response")
    return name


# Only fixed messages and numeric HTTP status are printed. Never echo provider
# messages, request headers, URLs, exception strings, response bodies, or tokens.
def safe_failure(error):
    if isinstance(error, urllib.error.HTTPError):
        hints = {
            400: "Google rejected the token request. Check the copied API key and request configuration.",
            401: "Google did not authenticate this API key.",
            403: "Google denied token creation. Check this key's API/application restrictions and existing project access.",
            404: "Google did not find the token endpoint/resource. Report this code so the API version can be checked.",
            429: "Existing quota/rate limit reached. Do not purchase access or increase quota.",
        }
        code = error.code
        if not isinstance(code, int) or not 100 <= code <= 599:
            return "Token request failed (unrecognized HTTP status)."
        return "Token request failed: HTTP %d. %s" % (code, hints.get(code, "Google service error; retry later if temporary."))
    reason = error.reason if isinstance(error, urllib.error.URLError) else error
    if isinstance(reason, ssl.SSLCertVerificationError):
        return "Token request failed: TLS certificate verification. Repair the local Python certificate trust setup; do not disable HTTPS verification."
    if isinstance(error, (urllib.error.URLError, TimeoutError)):
        return "Token request failed: network/DNS/TLS connection or timeout. Check local network and Python trust configuration."
    if isinstance(error, (ValueError, TypeError, AttributeError)):
        return "Token request failed: invalid model or unexpected token response. Report this message without any token or key."
    return "Token request failed: local helper error. Report this category without raw exception details."


def copy_token(token, runner=subprocess.run):
    runner(["/usr/bin/pbcopy"], input=token.encode(), check=True,
           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--model", default="gemini-3.8-live")
    args = parser.parse_args()
    if not sys.stdin.isatty():
        parser.error("Run interactively in a local terminal; do not pipe credentials.")
    print("Use only an existing Gemini API project with Live access and quota. No purchase or quota change is performed.")
    key = getpass.getpass("Existing Gemini API key (hidden, used only in memory): ").strip()
    if not key:
        print("No API key entered; no request sent.", file=sys.stderr)
        return 1
    try:
        token = mint(key, args.model)
    except Exception as error:
        print(safe_failure(error), file=sys.stderr)
        return 1
    finally:
        key = ""
    try:
        copy_token(token)
    except Exception:
        print("Google created a token, but macOS clipboard copy failed. Run in a local signed-in macOS terminal, then mint a fresh token.", file=sys.stderr)
        return 1
    print("Single-use token copied. Paste into Q-Siri and tap Start within 60 seconds.")
    print("Token creation alone does not verify Live access; wait for the app's Setup accepted diagnostic.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
