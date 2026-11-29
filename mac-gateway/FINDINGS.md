# CAR-6 findings

## Verdict

**Go** for the authenticated test commands below. **No-go** for a real iMessage until Tim names the one test contact.

The phone path Tim ran is still the reachability record. With `QSIRI_IMESSAGE_CONTACT` unset, `messages.send` is refused and Messages is not called. A named contact is outside this proof.

## What passed

Proof command: `node mac-gateway/prove.mjs`. Latest recorded run: `2026-11-28T17:26:06.759Z`, Node v26.13.1, darwin arm64. Full machine-readable result: [`evidence/local-proof.json`](evidence/local-proof.json). The client was a loopback HTTP stand-in for the phone. No token is in that file.

| Required proof | Result |
| --- | --- |
| Submit a test command and read durable status | `test.ping` completed with `{ "pong": true }` and `executionCount` 1. After `SIGKILL`, the sqlite row was still `completed` with that result. After restart, `GET` returned the same status. |
| Keep working during a long job | A 4-second `test.sleep` stayed `running` while 10 health checks returned (slowest 2.076 ms) and a second `test.ping` completed. |
| Reconnect without a second run | Five repeats of the running job's key returned the same id and `executionCount` 1. After `SIGKILL`, the row was still a single `running` attempt on disk, then `interrupted` on startup. Posting the same key again did not create a job or add a second `running` event. A new key still ran. |
| Cancel | A running sleep ended `cancelled` with `executionCount` 1. A queued sleep ended `cancelled` with `executionCount` 0 and no `running` event. A full queue (2 running, 4 waiting) rejected the next submit with `429` and stored nothing. |
| Authenticated command and event path | Missing and wrong bearer tokens got `401` and no job counts. Events after a saved cursor returned only newer events for that job. |

Also recorded: a second process on the same state directory exited, `0.0.0.0` and an unflagged Tailscale address never listened, a state directory outside `mac-gateway/` was refused and not created, and `messages.send` returned 400 without a job row.

## Phone check

On 28 November 2026 Tim signed the Mac and iPhone into the same Tailscale account with GitHub. From Shortcuts he posted `test.ping` with key `phone-ping-1` to the Mac's tailnet HTTPS name. The first reply was `running`. Playing the same shortcut again returned that job as `completed` and did not start a second run. The shortcut used JSON fields `key`, `command`, and an empty `args` object. The task screenshot shows that setup. The bearer secret in the screenshot is not recorded here.

That closes the phone reachability check. The walkthrough in the README stops at reading the job with GET. Cancel, a long job beside other work, and restart remain the local proof above. His earlier Mac cancel request used the placeholder `JOB_ID`, so that one request did not find a job.

## What was not tested

- A LAN address other than the tailnet HTTPS path.
- A real Messages send. The proof keeps the test contact unnamed, so `messages.send` stops before Messages is called. Delivery was not checked.
- Power loss, disk failure, or a pid that is recycled by an unrelated process. A live owner pid refuses a second gateway; a recycled pid can refuse startup even when the old process is gone.
- More than one Mac, or a gateway left running as a login item.

## Messages send

This section is the CAR-6 record. At that time `QSIRI_IMESSAGE_CONTACT` was unset, so `messages.send` returned 400, created no job, and did not call Messages. The current send rule is CAR-38 below. Restart still does not replay a job, so the same request cannot send twice after a crash.

## Next step

Nothing further is required for this reachability spike. A Messages command would be a new approval.

## CAR-22 findings

### Verdict
**Go** for the `weather.current` bounded tool adapter. It provides immediate structured weather data to the Q-Siri system without round-tripping through the agent.

### What passed
- `weather.current` handles invalid arguments (missing or empty location) safely before enqueuing.
- `weather.current` correctly queries `wttr.in` for the specified location and transforms the results into a fast, structured JSON object: `{ location, temperatureC, temperatureF, condition, windKmph, humidity }`.
- Downstream `wttr.in` failures are safely mapped and surfaced as clear job failures.
- Unit tests verify the adapter locally using a mocked fetch, ensuring CI reliability and avoiding external API reliance during tests.

### Next step
The Weather tool adapter is fully implemented and tested. It can be invoked via the Mac gateway with `command: "weather.current"`.

## CAR-21 findings

### Verdict
**Go** for optional Hindsight memory on the Mac gateway. Leave `QSIRI_HINDSIGHT_URL` unset and the gateway behaves as before.

### What it does
- Before a job runs, the gateway recalls memories for that command and arguments. Failure to reach Hindsight does not fail the job.
- After the job succeeds or fails, the gateway retains a short record of the command, arguments, and result. That write does not block the worker.
- When minting a Live token, the gateway asks Hindsight to reflect a short profile and, when one comes back, puts it in `systemInstruction`. A missing service still mints the token.

### Install
Set `QSIRI_HINDSIGHT_URL` to the Hindsight base URL, for example `http://localhost:8888`. The bank path is `/v1/default/banks/qsiri`.

## CAR-33 findings

### Verdict
**Go** for a gateway process restart. A job left `running` or `cancelling` becomes `interrupted`. Its `executionCount` stays the same, its worker is not started again, and its job folder stays. A job that was `queued` can run once after that. A finished job stays finished.

**No-go** for treating this as a phone check. It was not run on a phone, and it was not run with a live model.

### What passed
- `node --test mac-gateway/test-restart.mjs` restarts the ledger with a leftover running open request. That job becomes `interrupted` with `executionCount` 1. A queued `test.ping` then completes once. A cancelling weather row becomes `interrupted` and does not call the weather service. A finished ping stays finished. The job folder and its note stay, and no file is added.
- The phone's next read of that job id is `interrupted`. The spoken line remains `The request was interrupted on the Mac and was not run again. No file path.` The check does not submit the words again.
- `node --test mac-gateway/test-*.mjs site-worker/fixture.mjs` passed, 41 tests. `node mac-gateway/prove.mjs` printed `PROOF passed`. Recovery did not send a message, create a calendar event, or call the weather service.

### Install
Stop the gateway and start it again with the same command. No new environment variable. The state directory stays `mac-gateway/.state` unless `QSIRI_GATEWAY_STATE_DIR` was already set. The presentation site is unchanged.

## CAR-38 findings

### Verdict
**Go** for drafting one iMessage to a named contact after a spoken yes, and for refusing the send when that yes is missing, nobody matches, or several people match.

**No-go** for a real Messages send from this check. Contacts was not queried, Messages was not called, and nobody was texted. A send from Tim's phone waits until he tries it.

### What passed
- `node --test mac-gateway/test-messages-send.mjs` uses a fixture address book. A confirmed request for one Luca hands the draft text and that contact's handle to the test sender. The sender is not Messages. The same request key does not hand the draft off again.
- The same draft with `confirmed: false` throws before lookup and before the sender. A later unconfirmed message is refused the same way. No job row is created.
- "Luca" matches two fixture people, and "Bob" matches none. Both refuse before a job row, and the sender is not called.
- The Contacts lookup script compiles with `osacompile`. The check feeds it fixture lines. It does not run the script against the address book.
- `node mac-gateway/prove.mjs` refuses an unconfirmed draft with 400 and creates no job.

### Install
Rebuild Q-Siri and restart the gateway with the same command as the spoken ping. Do not set `QSIRI_IMESSAGE_CONTACT`. The ready line shows `"imessageAddressBook":true`. The first real send can ask for permission to control Contacts and Messages. Allow those prompts for the app that launched the gateway. Do not grant Full Disk Access.

## CAR-41 findings

### Verdict
**Go** for the confirmation gate. A note, a reminder, and an email are refused when `confirmed` is not true, and that refusal creates no job and does not call Notes, Reminders, Mail, or Contacts. One yes creates or sends once. A replay of that same request does not do it again. A later one is refused until it has its own yes. Mail uses one matching email address. Several matches, nobody matching, and a contact with no email address send nothing.

**No-go** for a real note, a real reminder, or a real email from this check. Those apps were not launched. The scripts were compiled and not run. This was not run on a phone and was not run with a live model. The AirPods audio path was left unchanged.

### What passed
- `node --test mac-gateway/test-notes-mail-reminders.mjs` uses stand-in apps and a fixture address book. A missing yes throws before lookup and before any stand-in is called. A second unconfirmed action is refused the same way.
- A confirmed note is handed off once. The same request key does not hand it off again. A different note on that key is rejected.
- A reminder with a time keeps that time. A reminder without a time does not gain one.
- One matching contact hands Mail that person's email, subject, and text. The result says `received: false`. "Luca" matches two fixture people. "Bob" matches none. "Sam Phone" has no email address. None of those call the stand-in.
- The Notes, Reminders, and Mail scripts compile with `osacompile`. The check does not run them.
- The voice instructions repeat the title and text for a note, the title and any given time for a reminder, and the recipient, subject, and text for an email, then wait for yes.
- `node --test mac-gateway/test-*.mjs site-worker/fixture.mjs` passed, 67 tests. `node mac-gateway/prove.mjs` printed `PROOF passed`. The proof refuses a note, a reminder, and an email when `confirmed` is false, and it creates no job for those refusals. It does not create a note, create a reminder, or send mail.

### Install
Restart the gateway with the same command as the spoken ping. The ready line shows `"notesCommand":true`, `"remindersCommand":true`, and `"mailCommand":true`. Rebuild Q-Siri. The first real note, reminder, or email can ask for permission to control Notes, Reminders, or Mail. A named email recipient can also ask for Contacts. Allow those prompts for the app that launched the gateway. Do not grant Full Disk Access. Do not treat this local check as a created note, a created reminder, or a sent email.
