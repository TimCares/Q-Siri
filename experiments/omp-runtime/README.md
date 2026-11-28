# CAR-4: isolated oh-my-pi runtime experiment

Status: local synthetic checks pass. Real model-backed checks remain unavailable because this process has no supported OMP credential binding. This is experimental code, not a production scheduler or phone integration.

## Reproduce

Use Bun **1.4.5** (upstream requires >=1.4.4) and Node **26.13.1**, on macOS arm64 for the recorded run. From this directory:

```sh
bun install --frozen-lockfile
mkdir -p .state
PI_CODING_AGENT_DIR="$PWD/.state/agent" TMPDIR="$PWD/.state" bun preflight.ts
BUN_BIN="$(command -v bun)" node check.mjs
PI_CODING_AGENT_DIR="$PWD/.state/agent" TMPDIR="$PWD/.state" bun sdk-probe.ts
```

`check.mjs` creates and removes its own state directory; `sdk-probe.ts` leaves native session files under `.state/sdk-probe/sessions`. Evidence snapshots are overwritten by each successful run. `OPENSSL_CONF=/dev/null` was also necessary for Node and Git in the Paperclip sandbox because the system OpenSSL config is unreadable. Bun was installed only in workspace scratch storage, with no global settings changed.

## Pin and source evidence

Executed package: `@oh-my-pi/pi-coding-agent@19.2.1`, exact dependency and transitive integrity pins in `bun.lock`. Tagged source: [`b55cd1bb664d8ab46ddc77f2a34eb47555dbf1ac`](https://github.com/can1357/oh-my-pi/tree/b55cd1bb664d8ab46ddc77f2a34eb47555dbf1ac). The installed `async/job-manager.ts` SHA-256 is `d8216e824a998f7a4769acdb7df6b69cab224d368daa8cbdd8986bbf18829573`, matched byte-for-byte against that commit. Initial investigation inspected main commit `49dc75e819b075b9dccdb6bce5e2100195f85a00`; final claims and execution use the release pin, not main.

Primary references at the release pin:

- [SDK lifecycle, session persistence, private registry requirement](https://github.com/can1357/oh-my-pi/blob/b55cd1bb664d8ab46ddc77f2a34eb47555dbf1ac/docs/sdk.md)
- [RPC prompt results, settlement, subagent subscriptions/cancellation](https://github.com/can1357/oh-my-pi/blob/b55cd1bb664d8ab46ddc77f2a34eb47555dbf1ac/docs/rpc.md)
- [Native job manager](https://github.com/can1357/oh-my-pi/blob/b55cd1bb664d8ab46ddc77f2a34eb47555dbf1ac/packages/coding-agent/src/async/job-manager.ts)
- [TaskTool session semaphore and async dispatch](https://github.com/can1357/oh-my-pi/blob/b55cd1bb664d8ab46ddc77f2a34eb47555dbf1ac/packages/coding-agent/src/task/index.ts)
- [Persisted subagent restoration](https://github.com/can1357/oh-my-pi/blob/b55cd1bb664d8ab46ddc77f2a34eb47555dbf1ac/packages/coding-agent/src/registry/persisted-scan.ts), [cold revival](https://github.com/can1357/oh-my-pi/blob/b55cd1bb664d8ab46ddc77f2a34eb47555dbf1ac/packages/coding-agent/src/registry/agent-lifecycle.ts)

## Native versus custom

| Responsibility | Native OMP | This experiment |
|---|---|---|
| Execute asynchronously | AsyncJobManager; TaskTool returns async handles | Calls real manager with safe fixture bodies |
| Bound subagents in one session | TaskTool semaphore, `task.maxConcurrency` | Separate persistent application admission cap; does not replace the TaskTool semaphore |
| Queued work | Native task spawn permits and queued flags | FIFO durable application intent, max 4 waiting / 2 running |
| Progress/results | Native progress callback, result/error, delivery sink, child events | Persist progress, immutable job UUID, result/error and cursor events in SQLite |
| Cancellation | Native per-job AbortController, owner filters; RPC `cancel_subagent` | Durable `cancelling` intent; hold slot until actual native promise settlement |
| Persistence | File-backed sessions, artifacts, persisted subagent refs, kill tombstones, parked/cold revival | Separate application ledger, idempotent request key and explicit interrupted outcome |
| Restart | Native transcripts can reopen and parked agents can revive on demand | No automatic re-execution: all queued/running/cancelling rows become interrupted |

Do not conclude OMP has no recovery support: it does have persisted subagent restoration. That restores conversation/agent identity; it does not establish an exactly-once product job outcome for external effects. Native AsyncJobManager rows are process-local and retained/evicted in memory. The wrapper stores product-facing state independently and deliberately makes no attempt to recreate native task execution after a crash.

The controller is a small single-owner JSON-lines process. SQLite transactions (WAL, synchronous FULL) persist intent before execution and update state/events together. A transactional PID owner record rejects a second live controller. PID reuse can conservatively refuse startup; multi-host ownership, power-loss durability, disk failure recovery, event retention and migrations are outside this proof. Native process-local job manager cancellation can report cancelled before a body settles; the wrapper uses `cancelling` and retains its slot until settlement. Non-cooperative tools require a future bounded kill policy; only cooperative safe fixtures are enabled here.

## Explicit async configuration and lifecycle

Do not carry old assumptions about RPC defaults into this pin. At **19.2.1**, RPC `applyProtocolDefaults()` pins each declared definition's default; `async.enabled` defaults **true**, `task.batch` true, `async.maxJobs` 100, `task.maxConcurrency` 32. `preflight.ts` tests those values and that explicit isolated overrides survive pinning. There is no `task.execution` setting in this pin.

For a bounded embedding, explicitly set `async.enabled=true`, `async.maxJobs=2`, `task.batch=true`, `task.maxConcurrency=1`, `task.isolation.enabled=false` for these report-only fixtures, and `task.workerThreads=0` for the in-process mock API. Use an explicit nonblocking task agent; an agent's `blocking` policy can make a task foreground. The SDK probe supplies isolated settings, a private AgentRegistry, file-backed SessionManager, disables ambient extensions/MCP/LSP, and invokes the native task tool. A CLI RPC host should pass the corresponding `--config key=value` overrides and validate effective behavior; no live RPC process was exercised here.

RPC subagent forwarding defaults off: send `set_subagent_subscription` with `level: "progress"` or `"events"`, use `get_subagents` to correlate actual subagent IDs and `cancel_subagent` for one child. Root `abort` is not the appropriate target-specific cancellation API. These RPC surfaces were inspected, not executed against a real model.

A steering/follow-up queue is input for the current conversation, not a durable application queue with request identities, explicit capacity and restart outcomes. SDK `agent_pause` with `yielded:true` can leave native work active; `waitForRunEnd()` is the SDK completion barrier. In RPC, `prompt_result` acknowledges yield and can report `sessionSettled:false`; wait for `session_settled` / `get_state.isSettled` before recycling the host. SDK `agent_end` and RPC per-loop `agent_end` have different semantics. The SDK probe observes a yielded pause with a live job and only later terminal completion.

## Observed checks and artifacts

- `evidence/synthetic.json`: **synthetic job bodies using real native AsyncJobManager**, not model/subagent inference. Two ~2-second paced hash jobs, 2 active / 4 waiting, overflow rejection, FIFO admission, stable UUIDs, duplicate request reuse and conflict, progress, deterministic 3,000-record SHA-256 results, deliberate worker failure, queued and running targeted cancellation while an unrelated job completes. Quick request latency is recorded during two active jobs. SIGKILL followed by restart retains prior results and cursor events, converts two running jobs and one queued job to interrupted, starts nothing automatically, and accepts a fresh explicit request. Concurrent ownership is refused.
- `evidence/sdk-synthetic.json`: **actual SDK + TaskTool + native subagent with scripted mock provider**, no inference. The mock delays a child response 1.5 seconds. Root yields with one native job running, answers a second prompt while that job is still active, then receives `SYNTHETIC_CHILD_RESULT` and reaches run end. Captures lifecycle frames and native result metadata; native session JSONL remains under ignored `.state`.
- `evidence/preflight.json`: exact Bun/package/source hash, checked config defaults and overrides, boolean credential presence only.

The controller's result field is the persisted artifact for this bounded proof: JSON containing the fixture marker, record count and SHA-256; events retain progress. No claimed artifact depends on an uncommitted temporary result file.

## Minimal future voice-facing contract

| Operation | Smallest contract |
|---|---|
| Submit | `submit(requestKey, workSpec) -> {jobId,status}`; retry same key returns same ID; changed spec conflicts |
| Retrieve | `status(jobId) -> {status,progress,result,error}` |
| Cancel | `cancel(jobId) -> {cancelled}`; accepted cancellation may remain cancelling until worker exit |
| Receive | `events(afterSequence) -> ordered page`; use last sequence to reconnect and deduplicate |

The proof exposes these as JSON lines, not HTTP or voice integration. Example: `{"id":"1","op":"submit","key":"hash-1","spec":{"steps":100,"delayMs":20}}`. Supported operations are submit/status/cancel/events and the inexpensive `quick` fixture. `events` pages are limited to 256; continue from the last sequence. The controller only accepts bounded local hash fixtures, not arbitrary commands or model instructions. A later adapter should associate app job IDs with native session/subagent IDs, forward native progress, and avoid marking completion at root yield. Real worker pooling should reuse native TaskTool limits rather than layer independent uncoordinated model fan-out.

## Missing checks and recommendation

No real provider inference, real model tool choice, live RPC cancellation, worker-thread execution, native cold revival after process loss, or external-effect recovery was verified. Paperclip connection discovery reports OpenAI usable by this agent, but the subprocess environment has no provider credentials or OMP auth-broker binding. No hidden provider files were read or copied, no keys requested in comments, and no account/quota settings changed. This is an integration/access gap, not evidence that Tim lacks a subscription.

Before phone integration, provide a supported binding of existing authorized model access into the isolated OMP profile (documented OMP login/broker or approved environment injection), then rerun the same responsiveness/queue/cancellation/failure/restart scenarios with real inference and native RPC subscriptions. Keep this task independent of CAR-3. Recommend OMP native sessions/tasks for execution plus the small application ledger/admission boundary; defer production scheduling and side-effect replay until explicitly designed.
