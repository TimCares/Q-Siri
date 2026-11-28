# Mac gateway

Minimal authenticated command gateway for Q-Siri. The phone submits a test command, reads durable job status and events, and cancels work. A long fixture does not block the next request. Repeating the same request key observes the original job and does not run it again.

This directory is only the reachability spike. It does not send Messages, drive the Mac UI, or replace the iPhone voice app. `messages.*` is rejected and no job row is created.

Job rules follow the [CAR-4](https://github.com/TimCares/Q-Siri/tree/car-4/runtime-experiment/experiments/omp-runtime) durable controller: write the intent before work starts, keep a cancelling job until the worker settles, and do not replay leftover work after the process dies. Nothing here imports `experiments/omp-runtime/`.

## What you need

- macOS with Node.js 22.5 or newer. The recorded proof used Node 26.13.1, which includes `node:sqlite`. No npm install.
- A token you type into the environment. At least 16 characters. It is the only credential.
- For the phone path: the Tailscale app installed on this Mac and on the iPhone, both signed into the same account. Install steps are below. That path was not exercised in the recorded proof.

## Run on the Mac

From the repository root:

```sh
cd /path/to/Q-Siri
read -rs QSIRI_GATEWAY_TOKEN
echo
export QSIRI_GATEWAY_TOKEN
node mac-gateway/src/cli.mjs
```

`read -rs` keeps the token off the screen and out of shell history. Do not put it in a file in this repository, a command-line argument, an issue comment, or a shortcut you share.

The process listens on `127.0.0.1:8787` and prints one JSON line when it is ready, like `{"ready":true,"host":"127.0.0.1","port":8787,...}`. Leave that terminal running. `127.0.0.1` means "this Mac only". The iPhone cannot open that address.

`read -rs` prints nothing while you type. Type the secret, press Return, and the next lines run. The secret is one you invent for this gateway. It is not your Mac password and not a Gemini key.

Check it from this Mac, in a second terminal, after `export QSIRI_GATEWAY_TOKEN` there too if that terminal does not already have it:

```sh
curl -sS -H "Authorization: Bearer $QSIRI_GATEWAY_TOKEN" \
  http://127.0.0.1:8787/v1/health

curl -sS -H "Authorization: Bearer $QSIRI_GATEWAY_TOKEN" \
  -H 'content-type: application/json' \
  -d '{"key":"phone-ping-1","command":"test.ping","args":{}}' \
  http://127.0.0.1:8787/v1/commands
```

The submit reply contains `"id":"..."`. That value is the job id. `JOB_ID` in older examples was a placeholder, not a real path. Copy the id into the next URL:

```sh
curl -sS -H "Authorization: Bearer $QSIRI_GATEWAY_TOKEN" \
  http://127.0.0.1:8787/v1/jobs/PASTE_THE_ID

curl -sS -H "Authorization: Bearer $QSIRI_GATEWAY_TOKEN" \
  "http://127.0.0.1:8787/v1/events?after=0&jobId=PASTE_THE_ID"
```

Start a long fixture, then cancel it before 8 seconds. Use a new `key` if `phone-sleep-1` was already used. Copy the new `id` from the reply. Do not type the letters JOB_ID.

```sh
curl -sS -H "Authorization: Bearer $QSIRI_GATEWAY_TOKEN" \
  -H 'content-type: application/json' \
  -d '{"key":"phone-sleep-2","command":"test.sleep","args":{"ms":8000,"steps":4}}' \
  http://127.0.0.1:8787/v1/commands

curl -sS -X POST -H "Authorization: Bearer $QSIRI_GATEWAY_TOKEN" \
  http://127.0.0.1:8787/v1/jobs/PASTE_THE_ID/cancel
```

A hit looks like `"cancelled": true`. The job then settles to `"status":"cancelled"`. While a sleep is running, `GET /v1/health` and another `test.ping` should both return without waiting for the sleep.

## Phone path

The node process you already started stays as it is. It only accepts connections from the Mac. Tailscale is a second program that gives the iPhone a private HTTPS address for that same process.

### 1. Install Tailscale on the Mac

Install it from [https://tailscale.com/download/mac](https://tailscale.com/download/mac) or the App Store. Open the app and sign in at login.tailscale.com. This Mac was not on a tailnet when the gateway was first written, so this install is required before any `tailscale` command works.

### 2. Install Tailscale on the iPhone

Install the Tailscale app and sign in with the same account. The login page is expected. After both devices show as connected, they are on the same tailnet. The phone still cannot open `127.0.0.1`.

### 3. Leave the gateway running, then publish it

The first terminal must still show the ready line. Open a second terminal and run:

```sh
tailscale serve --bg --https=443 http://127.0.0.1:8787
tailscale serve status
```

`tailscale serve` does not start the gateway and does not replace it. It tells Tailscale: when a device on my tailnet opens `https://<this Mac's tailnet name>`, forward that traffic to the program already listening on `127.0.0.1:8787`. `--bg` keeps that forwarder running after the command returns. `serve status` prints the `https://` name the phone should use.

If `tailscale` is not found, the Mac app is not installed or its command-line tool is not on your PATH. Open the Tailscale menu bar app and finish login before retrying.

### 4. Build the Shortcut on the iPhone

Shortcuts is the app already on the phone. You are creating a small request by hand.

1. Open Shortcuts. Tap the plus button.
2. Tap Add Action, search for `Get Contents of URL`, and add it.
3. In the URL field, paste `https://<the name from tailscale serve status>/v1/commands`.
4. Tap the method, which starts as GET, and change it to POST.
5. Open the headers section. Add a header named `Authorization`. Its value is `Bearer `, then the same secret you typed on the Mac. The phone does not have `$QSIRI_GATEWAY_TOKEN`, so type the secret into this field.
6. Add a header named `content-type` with value `application/json`.
7. Set the request body to JSON text:

```json
{"key":"phone-ping-1","command":"test.ping","args":{}}
```

8. Tap the play button. The result is a job record. `"pong": true` means the phone reached the Mac.

Use a new `key` for a new attempt. Sending the same key again returns the original job and does not run it a second time. If the shortcut stops early, read status with GET `https://<that name>/v1/jobs/<the id from the reply>`.

If Serve is unavailable, bind one Tailscale address instead of every interface. Stop the current gateway first, because it is already bound to `127.0.0.1:8787`:

```sh
export QSIRI_GATEWAY_ALLOW_REMOTE=1
export QSIRI_GATEWAY_HOST="$(tailscale ip -4)"
export QSIRI_GATEWAY_PORT=8787
node mac-gateway/src/cli.mjs
```

Then call `http://<that address>:8787/...` from the phone. This is plain HTTP inside the tailnet. Serve is the better default because it adds HTTPS. Do not port-forward this process to the public internet. `0.0.0.0` is refused even if the remote flag is set.

The agent environment that recorded `evidence/local-proof.json` did not have a usable Tailscale session, and no iPhone submitted a command. Treat the phone steps as unverified until you run them.

## Local proof

No token is required. The script creates a throwaway token in memory, runs the scenarios, and deletes its state directory:

```sh
node mac-gateway/prove.mjs
```

A passing run prints `PROOF passed` and rewrites `evidence/local-proof.json`. The token is not in that file. Share the JSON, not a token.

## API

All routes require `Authorization: Bearer <token>`.

| Request | Result |
| --- | --- |
| `GET /v1/health` | `{ ok, queued, running, cancelling }` |
| `POST /v1/commands` | Body `{ key, command, args }`. `201` on create, `200` when `key` matches the same command, `409` when `key` is reused for something else, `429` when 2 jobs are active and 4 are waiting. |
| `GET /v1/jobs/:id` | Durable job record. |
| `GET /v1/jobs?requestKey=` | Same record when the phone still has the key and lost the id. |
| `GET /v1/events?after=&jobId=` | Events with `seq` greater than `after`, up to 256. Continue from `nextAfter`. |
| `POST /v1/jobs/:id/cancel` | Queued work becomes `cancelled` without running. Running work becomes `cancelling`, then `cancelled`. |

Commands:

- `test.ping` with `{}` returns `{ "pong": true }`.
- `test.sleep` with `{ "ms": 50-10000, "steps": 1-20 }` reports progress and can be cancelled.
- `test.fail` records a fixture failure.
- Anything else, including `messages.send`, is a `400` and creates no job.

`executionCount` is how many times a worker actually started. Reconnect, restart, and cancel must not increase it for an existing key.

Status values: `queued`, `running`, `cancelling`, `completed`, `failed`, `cancelled`, `interrupted`.

`interrupted` means the gateway process died or was stopped while the job was queued, running, or cancelling. The next start keeps the row and does not run it again. Submit a new key for a new attempt.

State is `mac-gateway/.state/jobs.sqlite` (WAL, synchronous FULL) unless `QSIRI_GATEWAY_STATE_DIR` points at another directory inside `mac-gateway/`. A second process on the same directory exits. A recycled pid can also refuse startup; that false refusal is intentional.

## Limits

- Fixtures only. No shell, AppleScript, or Messages.
- One Mac process owns the state directory.
- Workers are cooperative. A future action has to honor cancel and must not block the Node event loop.
- Crash recovery is process death (including `SIGKILL`), not a disk-failure or power-loss study.
- The token is a shared bearer secret. Anyone who can reach the port and has the token can submit fixtures.
