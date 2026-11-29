# Mac gateway

Minimal authenticated command gateway for Q-Siri. The phone submits a test command, reads durable job status and events, and cancels work. A long fixture does not block the next request. Repeating the same request key observes the original job and does not run it again.

This directory is the phone's command path to the Mac. It can send one confirmed iMessage when a test contact is named. Until `QSIRI_IMESSAGE_CONTACT` is set to that phone number or email, `messages.send` is refused and Messages is not called. Other `messages.*` commands are still rejected, and no job row is created for a refusal. It can also ask Calendar to create one event after the title, start, and end have been confirmed. Tailscale is unchanged.

Job rules follow the [CAR-4](https://github.com/TimCares/Q-Siri/tree/car-4/runtime-experiment/experiments/omp-runtime) durable controller: write the intent before work starts, keep a cancelling job until the worker settles, and do not replay leftover work after the process dies. Nothing here imports `experiments/omp-runtime/`.

## What you need

- macOS with Node.js 22.5 or newer. The recorded proof used Node 26.13.1, which includes `node:sqlite`. No npm install.
- A token you type into the environment. At least 16 characters. It is the only credential.
- For the phone path: the Tailscale app on this Mac and on the iPhone, both signed into the same account. GitHub sign-in is fine. The procedure below is the one Tim completed.
- Optional: set `QSIRI_HINDSIGHT_URL` (for example `http://localhost:8888`) to recall and retain job memory, and to attach a short profile when minting a Live token. If that service is down, commands and token minting continue.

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

## One spoken ping from the iPhone

The voice app calls `test.ping` during a live session. Messages stays disabled. The long-lived Gemini key stays in this process. Each Start mints a new short-lived Live token. Minting is not a job and is not idempotent. Command keys still are: the phone derives `live:<function-call id>`, and a retry of that same id returns the original job.

From the repository root, set the gateway bearer as above, then set the existing Gemini key the same way:

```sh
read -rs QSIRI_GEMINI_API_KEY
echo
export QSIRI_GEMINI_API_KEY
node mac-gateway/src/cli.mjs
```

The ready line includes `"geminiKeyConfigured":true` when that variable is non-empty. It does not print the key or a Live token.

Publish the running gateway with the Tailscale serve steps in the phone procedure below. The phone needs the `https://….ts.net` origin only, with no path.

On the iPhone, rebuild Q-Siri, enter that URL and the gateway bearer, leave the fallback session token empty, and tap Start. When the status says Listening, say “Ping the Mac.” The line under the status is the gateway result. A finished ping reads `Result: pong true` and `Ran 1 time`. If the Mac cannot be reached, that line says so and does not claim success.

The microphone loop does not wait on the gateway. A repeated spoken ping is a new request. A retry of the same tool-call id is not.

## One confirmed calendar event

The voice session asks for a title, a start, and an end, repeats all three, and waits for a spoken yes. Only then does the phone submit `calendar.create` with `confirmed: true`. The Mac asks Calendar to make that one event. A return with `created: true` means Calendar made it. The voice says the title and the times Calendar recorded.

The ready line includes `"calendarCommand":true`. No extra environment variable is required. Restart the gateway after this build so the new command is loaded.

On the iPhone, rebuild Q-Siri and start a session the same way as the spoken ping. Say the title and the start and end. The voice repeats all three. Say yes. The line under the status is the gateway result. A created event reads `Calendar created` plus the title, and `Ran 1 time`. The same spoken request uses one gateway key and cannot create a second event.

The first real create raises a permission prompt for the app that launched the gateway, asking to control Calendar. Started from Cursor, the prompt names Cursor. Started from Terminal, it names Terminal. Allow it once. The create fails until that prompt is allowed, and the failure text is the result. Do not grant Full Disk Access. Do not use a Shortcut. This does not change the phone's screens.

Check the confirmation gate without creating an event:

```sh
node --test mac-gateway/test-calendar-create.mjs
```

## One confirmed iMessage

The voice session asks for one recipient and the exact text, repeats both, and waits for a spoken yes. Only then does the phone submit `messages.send` with `confirmed: true`. The Mac calls Messages' own `send` command for that text, to that recipient, on the iMessage account. A return from `send` means Messages accepted the request. The voice says that. It does not say the other person received it.

Do not set a contact until Tim names the one test contact. Leave the variable unset for every install until then. The gateway then refuses every send, including a request that already carries a recipient and text. The ready line shows `"imessageContactNamed":false`. Nothing is passed to Messages.

When Tim names the contact, put that phone number or email in the same terminal before starting the gateway. Use an E.164 number such as `+15551234567`, or an email. A display name is not enough, and this path does not look through Contacts or chats.

```sh
read -rs QSIRI_IMESSAGE_CONTACT
echo
export QSIRI_IMESSAGE_CONTACT
node mac-gateway/src/cli.mjs
```

`read -rs` keeps the contact off the screen. Restart the gateway after changing it. The ready line then shows `"imessageContactNamed":true` and does not print the contact.

On the iPhone, rebuild Q-Siri and start a session the same way as the spoken ping. Say the recipient and the exact text. The voice repeats both. Say yes. The line under the status is the gateway result. An accepted send reads `Messages accepted the request. That does not mean the other person received it.` If the contact is still unnamed, it reads `The Mac will not send until the test contact is named.`

The same spoken request uses one gateway key and cannot send twice. A different message needs its own recipient, text, repeat, and yes. If the recipient is not the named contact, the Mac refuses and does not call Messages.

The first real send raises an Automation prompt for the app that launched the gateway, asking to control Messages. Started from Cursor, the prompt asks to let Cursor control Messages. Allow it once. The send fails until that prompt is allowed, and a later send can then complete. The prompt names the launching app, so a start from Terminal asks for Terminal instead. Do not grant Full Disk Access. Do not open the Messages window to check delivery. If Messages does not return, look at the test contact's device before asking again.

Leave the existing `tailscale serve` publication as it is. This does not add a Shortcut, a window click, or a second tunnel.

If `geminiKeyConfigured` is false, Start tells you to set the key. With both gateway fields empty, the app can still paste a token from `python3 ios/tools/mint_token.py`, and that fallback cannot call the Mac.

Check the mint contract and the non-blocking ping without a phone:

```sh
node --test mac-gateway/test-voice-wire.mjs mac-gateway/test-open-cancel.mjs mac-gateway/test-restart.mjs mac-gateway/test-open-many.mjs
node --test site-worker/fixture.mjs
node mac-gateway/prove.mjs
```

## Phone procedure

This is the whole phone path. It ends when the same shortcut returns the original completed job. Sign the Mac and the iPhone into Tailscale with the same account. GitHub sign-in is fine.

1. On the Mac, install Tailscale from [https://tailscale.com/download/mac](https://tailscale.com/download/mac) or the App Store. Open it and sign in at login.tailscale.com.
2. On the iPhone, install Tailscale and sign in with that same account. The login page is expected. Both devices should show as connected. The phone still cannot open `127.0.0.1`.
3. In one Mac terminal, start the gateway and leave it running. The ready line shows `"host":"127.0.0.1","port":8787`.
4. In a second terminal, publish that already-running process. `tailscale serve` does not start or replace the gateway. It forwards tailnet HTTPS to `127.0.0.1:8787`:

```sh
tailscale serve --bg --https=443 http://127.0.0.1:8787
tailscale serve status
```

`serve status` prints an `https://` name ending in `.ts.net`. That is the phone's host. If `tailscale` is not found, finish the Mac app login first.

5. On the iPhone, open Shortcuts and tap plus. Add **Get Contents of URL**. On a German phone the action is **Inhalte von URLs abrufen**.
6. Set the URL to `https://<the name from serve status>/v1/commands`.
7. Set **Method** / **Methode** to POST.
8. Add two headers. `Authorization` is `Bearer ` plus the secret you typed on the Mac. `content-type` is `application/json`. The phone does not have `$QSIRI_GATEWAY_TOKEN`.
9. Set **Request Body** / **Haupttext anfordern** to JSON, with three fields:
   - `key`: `phone-ping-1`
   - `command`: `test.ping`
   - `args`: an empty object. The German editor shows this as `0 Objekte`.
10. Tap play. The first reply can say `"status":"running"` if it returns before the ping finishes. The stored job then becomes `"status":"completed"`.
11. Tap play again without changing the key. The reply is that same job, now `"completed"`. It does not run a second time.
12. To read the job without submitting, use GET `https://<that name>/v1/jobs/<the id from the reply>`.

Stop here. A new `key` is a new attempt. The same `key` always returns the original job.

If Serve is unavailable, stop the current gateway and bind one Tailscale address instead:

```sh
export QSIRI_GATEWAY_ALLOW_REMOTE=1
export QSIRI_GATEWAY_HOST="$(tailscale ip -4)"
export QSIRI_GATEWAY_PORT=8787
node mac-gateway/src/cli.mjs
```

Then call `http://<that address>:8787/...` from the phone. Serve is the path above, and it is the one to use. Do not port-forward this process to the public internet. `0.0.0.0` is refused even if the remote flag is set.

Tim ran steps 1–11 on 28 November 2026. The first phone reply was `running`, and the same key then returned `completed` without a second run. The screenshot of that shortcut is on the task. It contains the start of the bearer secret, so the secret is not copied into this file.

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
| `POST /v1/live-token` | Body `{}` or `{ "model" }`. `201` with a single-use `auth_tokens/…` credential. `503` when `QSIRI_GEMINI_API_KEY` is unset. The Gemini key is not returned. |
| `POST /v1/commands` | Body `{ key, command, args }`. `201` on create, `200` when `key` matches the same command, `409` when `key` is reused for something else, `429` when 2 jobs are active and 4 are waiting. |
| `GET /v1/jobs/:id` | Durable job record. |
| `GET /v1/jobs?requestKey=` | Same record when the phone still has the key and lost the id. |
| `GET /v1/events?after=&jobId=` | Events with `seq` greater than `after`, up to 256. Continue from `nextAfter`. |
| `POST /v1/jobs/:id/cancel` | Queued work becomes `cancelled` without running. Running work becomes `cancelling`, then `cancelled`. |
| `GET /v1/open-requests` | Every open request that is still queued, running, or stopping, oldest first. Each item is `id`, `status`, `summary`, and `createdAt`. The summary is a short status, not a result, and it has no file path. A ping, the weather, a message, and a calendar event are not included. A finished open request is not included. |
| `POST /v1/open-requests/:id/cancel` | Stops that open request. An empty body only. A running worker is aborted and the job becomes `cancelled`. The job folder stays. A second cancel does not run it again. A finished job keeps its result. An unknown id is `404` and creates no job. Weather, a message, and a calendar event are `409` and stay as they were. |

Commands:

- `test.ping` with `{}` returns `{ "pong": true }`.
- `test.sleep` with `{ "ms": 50-10000, "steps": 1-20 }` reports progress and can be cancelled.
- `test.fail` records a fixture failure.
- `weather.current` with `{ "location" }` returns `{ location, temperatureC, temperatureF, condition, windKmph, humidity }` from `wttr.in`. An empty location is `400` and creates no job. A downstream failure fails the job.
- `messages.send` with `{ "recipient", "text", "confirmed": true }` sends that one text on iMessage when `recipient` is the named test contact. The result `{ "accepted": true, "service": "iMessage", "receivedByOtherPerson": false }` means Messages accepted the request. While the contact is unnamed, the recipient differs, or `confirmed` is not true, the response is `400` and no job is created.
- `calendar.create` with `{ "title", "start", "end", "confirmed": true }` asks Calendar to make one event. `start` and `end` are ISO-8601 datetimes. A missing offset uses this Mac's local time. The result `{ "created": true, "calendar", "eventId", "title", "start", "end" }` means Calendar made that event. `{ "alreadyPresent": true }` means that request key was already on the calendar, so Calendar was not asked to make another. While `confirmed` is not true, the response is `400` and no job is created. The same request key returns that job and does not make a second event.
- `open.request` with `{ "text" }` hands those words to pinned oh-my-pi 19.2.1 through Bun 1.4.5. Set `QSIRI_OMP_ROOT` to the existing install. The worker does not install or upgrade it. The worker is given read, write, a shell, and web search, and the shell starts in `jobs/<job-id>/`. The agent's own limit is 14 minutes. The process is killed after 15 minutes if it has not finished, and that kill is a failure. Files stay under `jobs/<job-id>/`. `GET /v1/open-requests` lists the ones still queued, running, or stopping, including ones started earlier. While the worker runs, `progress` is a short status line, plus a step or percent only when the worker sends one. The job stays `running` until the worker process finishes. The phone keeps that job id. If the connection drops, the next check is `GET /v1/jobs/:id` and does not submit the words again. If this process restarts while that job is `running` or `cancelling`, the same read is `interrupted`, `executionCount` is unchanged, the worker is not started again, and the job folder stays. No file is added. A job that was `queued` can run after that restart. A new voice session reads that same id while it is still running. A new spoken request with different words starts its own job while that one is still running. The first job keeps running. A finished job is left finished, and a later new request can start. `POST /v1/open-requests/:id/cancel` aborts that worker. The status becomes `cancelled`, the folder stays, and a write outside it stays refused. The same id stops once. A second cancel does not start the worker again. Cancelling a finished open request leaves its result. `previewPath` is included only when a file exists in that folder. A page is allowed there and is not required. The folder is not published.
- Anything else, including other `messages.*` commands, is a `400` and creates no job.

`executionCount` is how many times a worker actually started. Reconnect, cancel, and restart do not increase it for a job that was already running, cancelling, or finished. A queued job can start once after a restart. That start is its first execution.

Status values: `queued`, `running`, `cancelling`, `completed`, `failed`, `cancelled`, `interrupted`.

`interrupted` means the gateway process died or was stopped while the job was running or cancelling. The next start keeps the row, leaves `executionCount` unchanged, and does not run it again. A job that was still queued can run. A finished job stays finished. This recovery does not send a message, create a calendar event, or call the weather service. Submit a new key for a new attempt of the interrupted job.

Restart is the same start command. No new environment variable. Stop the process and start it again on the same state directory.

State is `mac-gateway/.state/jobs.sqlite` (WAL, synchronous FULL) unless `QSIRI_GATEWAY_STATE_DIR` points at another directory inside `mac-gateway/`. A second process on the same directory exits. A recycled pid can also refuse startup; that false refusal is intentional.

## Limits

- One confirmed iMessage, and only to the named test contact, through Messages' `send` command. No inbox read, no Full Disk Access, and no Messages window. An unnamed contact refuses before that command runs.
- One confirmed calendar event, through Calendar's own create. No calendar read command, no Shortcut, and no Full Disk Access. The first create can raise a permission prompt that names the app which launched the gateway. Allow that prompt. Do not grant any other access to get past it.
- One Mac process owns the state directory.
- Workers are cooperative. A future action has to honor cancel and must not block the Node event loop.
- Crash recovery is process death (including `SIGKILL`), not a disk-failure or power-loss study.
- The token is a shared bearer secret. Anyone who can reach the port and has the token can submit fixtures.
