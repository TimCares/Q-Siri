# Mac gateway

Minimal authenticated command gateway for Q-Siri. The phone submits a test command, reads durable job status and events, and cancels work. A long fixture does not block the next request. Repeating the same request key observes the original job and does not run it again.

This directory is only the reachability spike. It does not send Messages, drive the Mac UI, or replace the iPhone voice app. `messages.*` is rejected and no job row is created.

Job rules follow the [CAR-4](https://github.com/TimCares/Q-Siri/tree/car-4/runtime-experiment/experiments/omp-runtime) durable controller: write the intent before work starts, keep a cancelling job until the worker settles, and do not replay leftover work after the process dies. Nothing here imports `experiments/omp-runtime/`.

## What you need

- macOS with Node.js 22.5 or newer. The recorded proof used Node 26.13.1, which includes `node:sqlite`. No npm install.
- A token you type into the environment. At least 16 characters. It is the only credential.
- For the phone path: Tailscale on this Mac and on the iPhone, same tailnet. That path is documented below and was not exercised in the recorded proof.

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

The process listens on `127.0.0.1:8787` and prints one JSON line when it is ready. Leave it running.

Check it from this Mac:

```sh
curl -sS -H "Authorization: Bearer $QSIRI_GATEWAY_TOKEN" \
  http://127.0.0.1:8787/v1/health

curl -sS -H "Authorization: Bearer $QSIRI_GATEWAY_TOKEN" \
  -H 'content-type: application/json' \
  -d '{"key":"phone-ping-1","command":"test.ping","args":{}}' \
  http://127.0.0.1:8787/v1/commands

curl -sS -H "Authorization: Bearer $QSIRI_GATEWAY_TOKEN" \
  http://127.0.0.1:8787/v1/jobs/JOB_ID

curl -sS -H "Authorization: Bearer $QSIRI_GATEWAY_TOKEN" \
  "http://127.0.0.1:8787/v1/events?after=0&jobId=JOB_ID"
```

Start a long fixture, then cancel it:

```sh
curl -sS -H "Authorization: Bearer $QSIRI_GATEWAY_TOKEN" \
  -H 'content-type: application/json' \
  -d '{"key":"phone-sleep-1","command":"test.sleep","args":{"ms":8000,"steps":4}}' \
  http://127.0.0.1:8787/v1/commands

curl -sS -X POST -H "Authorization: Bearer $QSIRI_GATEWAY_TOKEN" \
  http://127.0.0.1:8787/v1/jobs/JOB_ID/cancel
```

Poll the job until `status` is `cancelled`. A cancel of work that has already started returns immediately with `cancelling`; the terminal `cancelled` status follows when the fixture notices the abort.

While that sleep is running, `GET /v1/health` and another `test.ping` should both return without waiting for the sleep.

## Phone path

Prefer Tailscale Serve so the gateway stays on loopback and the phone gets HTTPS:

```sh
tailscale serve --bg --https=443 http://127.0.0.1:8787
tailscale serve status
```

On the iPhone, use Shortcuts → Get Contents of URL.

- URL: `https://<the MagicDNS name from serve status>/v1/commands`
- Method: POST
- Header: `Authorization` with value `Bearer <token>`
- Header: `content-type` with value `application/json`
- Body:

```json
{"key":"phone-ping-1","command":"test.ping","args":{}}
```

Use a new key for a new attempt. Send the same key again only to reconnect: the gateway returns the original job and does not start a second run. If the shortcut is interrupted, read status with `GET /v1/jobs/JOB_ID` and continue events with `GET /v1/events?after=LAST_SEQ&jobId=JOB_ID`.

If Serve is unavailable, bind one Tailscale address instead of every interface:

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
