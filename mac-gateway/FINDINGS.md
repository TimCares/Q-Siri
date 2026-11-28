# CAR-6 findings

## Verdict

**No-go** for adding a real Messages action next.

The local command gateway is a **go** as a test-command substrate only. The iPhone path was not run, Tailscale is not installed on the machine that recorded the proof, and this spike rejects `messages.*` on purpose.

## What passed

Proof command: `node mac-gateway/prove.mjs`. Latest recorded run: `2026-11-28T14:47:18.967Z`, Node v26.13.1, darwin arm64. Full machine-readable result: [`evidence/local-proof.json`](evidence/local-proof.json). The client was a loopback HTTP stand-in for the phone. No token is in that file.

| Required proof | Result |
| --- | --- |
| Submit a test command and read durable status | `test.ping` completed with `{ "pong": true }` and `executionCount` 1. After `SIGKILL`, the sqlite row was still `completed` with that result. After restart, `GET` returned the same status. |
| Keep working during a long job | A 4-second `test.sleep` stayed `running` while 10 health checks returned (slowest 2.076 ms) and a second `test.ping` completed. |
| Reconnect without a second run | Five repeats of the running job's key returned the same id and `executionCount` 1. After `SIGKILL`, the row was still a single `running` attempt on disk, then `interrupted` on startup. Posting the same key again did not create a job or add a second `running` event. A new key still ran. |
| Cancel | A running sleep ended `cancelled` with `executionCount` 1. A queued sleep ended `cancelled` with `executionCount` 0 and no `running` event. A full queue (2 running, 4 waiting) rejected the next submit with `429` and stored nothing. |
| Authenticated command and event path | Missing and wrong bearer tokens got `401` and no job counts. Events after a saved cursor returned only newer events for that job. |

Also recorded: a second process on the same state directory exited, `0.0.0.0` and an unflagged Tailscale address never listened, a state directory outside `mac-gateway/` was refused and not created, and `messages.send` returned 400 without a job row.

## What was not tested

- An iPhone, Shortcuts, or any other device submitting a command.
- Tailscale Serve, MagicDNS, or a bind to a tailnet address. `tailscale` is not installed here.
- A LAN address other than loopback.
- Messages delivery, AppleScript, or any Mac UI automation.
- Power loss, disk failure, or a pid that is recycled by an unrelated process. A live owner pid refuses a second gateway; a recycled pid can refuse startup even when the old process is gone.
- More than one Mac, or a gateway left running as a login item.

## Why Messages is no-go

1. The phone has not reached this gateway. A Messages action on a path only proven on `127.0.0.1` does not meet the reachability bar.
2. The approved spike excludes sending Messages. The gateway has no send command, and the proof shows that family of commands is rejected.
3. Restart does not replay work. That is the right default for a side effect such as a send, but a real Messages command still needs its own dry-run, idempotency rule, and a separate approval. Do not add it in this directory yet.

## Next step

Tim runs the phone steps in [`README.md`](README.md): start the gateway, put it on the tailnet with Tailscale Serve, and submit `test.ping` plus a cancel of `test.sleep` from the iPhone. That result is what would reopen a Messages design. Until then, the next change should stay a test command.
