#!/usr/bin/env python3
"""Local, interactive session-token helper. Never stores or prints a permanent key."""
import argparse
import datetime as dt
import getpass
import json
import re
import subprocess
import sys
import urllib.request

ENDPOINT = "https://generativelanguage.googleapis.com/v1beta/auth_tokens"


def token_request(key, model, now=None):
    if not re.fullmatch(r"[a-zA-Z0-9._-]+", model):
        raise ValueError("Invalid model name")
    now = now or dt.datetime.now(dt.timezone.utc)
    iso = lambda value: value.isoformat().replace("+00:00", "Z")
    body = {"uses": 1, "expireTime": iso(now + dt.timedelta(minutes=10)),
            "newSessionExpireTime": iso(now + dt.timedelta(seconds=60)),
            "liveConnectConstraints": {"model": "models/" + model}}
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


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--model", default="gemini-3.8-live")
    args = parser.parse_args()
    if not sys.stdin.isatty():
        parser.error("Run interactively in a local terminal; do not pipe credentials.")
    print("Use only an existing Gemini API project with Live access and quota. No purchase or quota change is performed.")
    key = getpass.getpass("Existing Gemini API key (hidden, used only in memory): ")
    if not key:
        return 1
    try:
        token = mint(key, args.model)
        key = ""
        subprocess.run(["/usr/bin/pbcopy"], input=token.encode(), check=True)
    except Exception:
        # Exceptions/HTTP response bodies can include credentials. Do not print them.
        print("Token creation/copy failed. Check existing project access, model, network, and macOS clipboard locally.", file=sys.stderr)
        return 1
    print("Single-use token copied. Paste into Q-Siri and tap Start within 60 seconds.")
    print("Token creation alone does not verify Live access; wait for the app's Setup accepted diagnostic.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
