# CAR-4: isolated oh-my-pi runtime experiment

Status: synthetic checks pass. Real Gemini listing/inference and native AsyncJobManager runtime scenarios are verified from Tim's local authenticated runs (`gemini-check` passed_with_warning; `gemini-runtime` passed with `runtimeScenariosVerified=true`). Agent runs still lack a bound GEMINI_API_KEY, so further provider calls require either that binding or another local key-bearing terminal. This is experimental code, not a production scheduler or phone integration.

## Reproduce

Use Bun **1.4.5** (upstream requires >=1.4.4) and Node **26.13.1**, on macOS arm64 for the recorded run. Use the Node launcher below from any caller directory; replace the absolute path with this experiment directory in your CAR-4 checkout. Run setup first for a fresh checkout. The launcher detects its local Bun even when Bun is absent from PATH; an optional BUN_BIN override must select Bun 1.4.5.

```sh
node /absolute/path/to/experiments/omp-runtime/run.mjs setup
node /absolute/path/to/experiments/omp-runtime/run.mjs install
node /absolute/path/to/experiments/omp-runtime/run.mjs preflight
node /absolute/path/to/experiments/omp-runtime/run.mjs check
node /absolute/path/to/experiments/omp-runtime/run.mjs sdk
node /absolute/path/to/experiments/omp-runtime/run.mjs layout
node /absolute/path/to/experiments/omp-runtime/run.mjs controller
```

The launcher uses the experiment as the child cwd and sets its cache/temp/profile locations **before Bun starts**. Use it for installation as well as execution: direct Bun startup may create interpreter caches before application code can redirect them. All application paths are also anchored to the script directory rather than the caller cwd. Dependencies live in this directory's ignored node_modules; generated profiles, sessions, SQLite databases, install caches and runtime temp files live in ignored .state. Evidence snapshots stay in evidence. The optional controller state-directory argument must resolve under this experiment's .state, including through existing symlinks; traversal, external absolute paths and escaping symlinks are rejected.

check.mjs creates and removes its own state directory; sdk-probe.ts leaves native session files under .state/sdk-probe/sessions. Evidence snapshots are overwritten by successful checks. OPENSSL_CONF=/dev/null was necessary for Node and Git in the Paperclip sandbox because the system OpenSSL config is unreadable. Bun was installed only in workspace scratch storage and moved under .state/tools; no global settings changed.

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

## Directory isolation verification (CAR-1 follow-up)

The initial published commit a1f5d92 was inspected directly through GitHub: all 11 changed paths were under experiments/omp-runtime, with no root configuration or iOS changes. GitHub's all-state PR query for TimCares:car-4/runtime-experiment returned no PR; no PR was created or merged. The final follow-up remains on that same branch.

Cross-directory testing found cwd-relative state/evidence paths and a scratch dependency symlink in the local setup. Those were fixed with paths.mjs and the caller-independent run.mjs launcher; dependencies and prior scratch database/cache state were moved into the experiment. layout-check.mjs runs preflight, native SDK, default controller and frozen install from the experiment's parent with inherited cache/profile/temp variables deliberately pointing outside. It verifies the parent listing is unchanged, the default database is under .state, dependencies are local, and escaping state paths are rejected. evidence/layout.json records the passing regression. This is a functional confinement check for the supplied commands, not a replacement for filesystem sandboxing or protection against concurrent malicious symlink changes.

The separate real-provider access blocker is unchanged. All rerun results remain synthetic.

## Gemini candidate and secure local entry (28 November 2026)

Gemini is the first candidate for the remaining real-model checks. The reported AI Studio “Default Gemini API Key” screenshot supplies no usable credential. Tier 1 is not evidence of a sponsored balance, eligible credit, or successful model request. No authenticated Gemini request has been made.

### Verified against the installed pin

The existing `@oh-my-pi/pi-ai@19.2.1` implementation in [google.ts at the pinned commit](https://github.com/can1357/oh-my-pi/blob/b55cd1bb664d8ab46ddc77f2a34eb47555dbf1ac/packages/ai/src/providers/google.ts) resolves `options.apiKey || getEnvApiKey(model.provider)` and sends it in the `x-goog-api-key` header. The installed provider catalog maps provider `google` to `GEMINI_API_KEY`. The provider's request path is `/v1beta/models/<model.id>:streamGenerateContent`.

Inspected source SHA-256:
- `providers/google.ts`: `81b79ae7909c7fce7a52e41e8df662a756a340ac31ce137da8b0f964ca4dd6ff`
- `env-api-key.ts`: `fca4963934d4a766a6a0b765029cc0ddef83edc25e3c80b7bd6f514220a1f000`

No upgrade is needed for this credential path. Use this pin's `GEMINI_API_KEY`, rather than assuming every environment alias supported by Google's own SDK also works in OMP. Explicit in-memory `apiKey` is another supported provider option, but the key must never be hard-coded in a source file. Neither path exports an existing Paperclip account automatically. Do not change the development agents' provider/model configuration.

### Secure local terminal entry

Tim can run the following in a private local **zsh** terminal. Replace only the launcher path. The key is typed or pasted at the hidden prompt, not into the command, a task comment, Git, a .env file, or shell startup configuration.

```zsh
(
  set +x
  read -rs 'GEMINI_API_KEY?Gemini API key (hidden; local terminal only): ' || exit 1
  printf '\n'
  [[ -n "$GEMINI_API_KEY" ]] || exit 1
  export GEMINI_API_KEY
  trap 'unset GEMINI_API_KEY' EXIT
  node /absolute/path/to/experiments/omp-runtime/run.mjs preflight
)
```

This snippet was checked with `zsh -n`; it was **not** executed with a real key. The variable exists only in this subshell and its child processes and is removed on exit. The launcher retains the existing experiment-local caches/temp/profile paths. It does not store the key. The preflight records only the boolean presence of the variable; it makes no provider call and proves neither authentication nor model availability. Closing the subshell also means a later Paperclip run does not inherit this key. An actual bounded probe must run within the same locally authenticated process or use a separately supported secure environment binding; do not forward the key through task messages. Ordinary local processes with sufficient OS privileges can inspect process environments, so this is process-local entry rather than a credential vault.

Google documents environment-variable authentication in [Using Gemini API keys](https://aistudio.google.com/docs/api-key). The shorter-lived entry above uses that mechanism without writing a persistent shell export.

### Before any real model request

Confirm the hackathon project's currently applicable allowance in AI Studio's [Usage](https://aistudio.google.com/usage) and [Billing](https://aistudio.google.com/billing) views: project identity, existing eligible free quota or credits, credit applicability to the Gemini Developer API, expiry/balance where applicable, and whether requests could charge a payment method. Do not enable billing, buy/prepay credits, enable auto-reload, increase quota, or assume a general Cloud/hackathon credit covers this endpoint. If existing terms require any new purchase or unclear additional charges, keep provider checks blocked.

Google's [billing guidance](https://aistudio.google.com/docs/billing) distinguishes tiers from available credit and imposes applicability conditions on promotional credits; [pricing](https://ai.google.dev/gemini-api/docs/pricing) is model-specific. These sources were read on 28 November 2026; the screenshot does not establish which terms apply to Tim's project. Record only non-secret confirmation of the applicable allowance.

Once a key and allowance are confirmed, identify an accessible text/tool-capable model supported by both the project and the pinned catalog, then select its exact ID explicitly. Do not silently use OMP's catalog default (`gemini-3.1-pro-preview` in this install), upgrade the package, or substitute another provider. Model catalog presence alone is not account access. After allowance confirmation, an authenticated model-list/access check and one tiny capped request can establish access, followed by the approved local runtime scenarios. Bound time, output tokens, total requests, concurrency and retry count; record usage and stop on authentication, payment, quota or model-access errors. A local request/token cap limits the experiment but is not a provider-enforced monetary cap.

The staged checks must remain distinct: credential entered -> preflight presence -> authenticated model access -> tiny real inference -> native task/queue/cancellation/restart validation. None of the last three stages is verified yet; the earlier synthetic results are unchanged.

## Recovering from spawnSync bun ENOENT

This error means the Bun executable was not found; preflight never reached credential inspection. From the CAR-4 repository checkout, run:

```sh
node experiments/omp-runtime/run.mjs setup
node experiments/omp-runtime/run.mjs install
node experiments/omp-runtime/run.mjs preflight
```

setup uses Node alone, downloads the pinned official Bun 1.4.5 macOS arm64/x64 release, verifies its embedded SHA-256 release digest, verifies the executable version, and installs only under experiments/omp-runtime/.state/tools. It is idempotent; it does not require a Gemini credential, sudo, shell-profile edits or a global install. install then installs the locked OMP dependencies under this experiment. Supported launcher operations automatically prefer BUN_BIN when explicitly supplied, then the local executable, then Bun on PATH, and require 1.4.5. If the key was entered only in a subshell that has since closed, it must be entered again with the hidden-input snippet before a presence check; never paste it into a command or task comment. A successful preflight still does not verify model access or billing eligibility.

bootstrap-check.mjs reproduces missing Bun with an empty PATH, verifies the actionable error, performs a real checksum-verified local download, then runs frozen install/preflight from another cwd with no Gemini credential. evidence/bootstrap.json records the result. The Apple Silicon path is exercised here; the Intel download digest is recorded from the same official release but execution on Intel is unverified. See [Bun installation and direct downloads](https://bun.sh/docs/installation) and [pinned release](https://github.com/oven-sh/bun/releases/tag/bun-v1.4.5). Existing model/credit gates and the prior synthetic labels remain unchanged.

## Authenticated Gemini smoke check after successful preflight

Tim confirmed eligible free Gemini API quota in the task's authenticated allowance response on 28 November 2026. This resolves the allowance question for that project; it is a user confirmation, not an independent billing measurement. The local preflight output with GEMINI_API_KEY=true confirms environment delivery to that local process. The old hard-coded missing-binding message was corrected in 9ea770a; preflight intentionally makes no provider request.

From the CAR-4 checkout, in the **same terminal environment that has GEMINI_API_KEY**, run:

```sh
CAR4_GEMINI_ALLOWANCE=free node experiments/omp-runtime/run.mjs gemini-check
```

This selects the exact `google/gemini-3.1-flash-lite` model from the pinned 19.2.1 catalog. Its text input/output has a free-tier listing in [Google's pricing documentation](https://aistudio.google.com/docs/pricing#gemini-3.1-flash-lite), checked 28 November 2026; account eligibility is the user's confirmed project condition. There is no automatic provider/model fallback or package upgrade. Do not use the allowance flag for a different unconfirmed project.

The check first calls the official [models-list API](https://aistudio.google.com/api-reference/models) (one page of up to 1,000 models) and requires the selected model plus generateContent support to be listed. It then makes one tiny text-only inference through the actual OMP `streamGoogle` provider: “Reply with exactly OK.” Limits: 30 seconds total, 64 requested output tokens, no tools/grounding, at most one model-list network request plus one generation network request. The transport rejects extra requests/automatic retries and redirects to other origins. Missing key, missing allowance flag, unavailable catalog/model, authentication/payment/quota errors and inference failure stop the check. A local cap does not enforce a monetary limit at Google, and this command cannot inspect billing eligibility.

Output is sanitized JSON containing model ID, status, request counts, whether the response matched the fixture, and token usage where returned. No key, account identifier, raw model response or raw provider error is printed. It is safe to share this JSON result for review; **never share the key**. An ignored local copy is written to `evidence/gemini-access-local.json`. All setup/cache/profile/temp files remain inside the experiment. The script uses process-local credentials directly and does not change development-agent settings.

`gemini-test` runs offline transport fixtures instead of real network requests:

```sh
node experiments/omp-runtime/run.mjs gemini-test
```

The fixture suite verifies missing-key/allowance gates, native OMP stream parsing, request/output caps, sanitized output, listing rejection on 401/402/403/429 and unavailable-model handling without fallback. `evidence/gemini-check-synthetic.json` is explicitly synthetic: its nested fixture success is not evidence of real model access. No real Gemini request was made by the implementation run because the key exists only in Tim's local shell. A successful real smoke check will establish only model listing and tiny inference; it will not mark task delegation, responsiveness, cancellation or restart scenarios as model-verified.

## Interpreting a fixture mismatch after a real response

Tim reported two authenticated local runs (task comment 2ddee30a-8c11-467c-9aee-01b0fdcc2607). Both listed the selected model and reached the normal provider-completion path, with one generation request and usage of 6 input + 2 output = 8 tokens. Times were 861.047 ms and 842.010 ms. Both failed the original exact `text === 'OK'` assertion. These are user-reported real provider results, not synthetic fixtures; they do not establish the model's exact response or any runtime scheduler behavior.

The original probe conflated prompt compliance with inference access. It now reports them separately. `generationAccepted` records successful generation HTTP status, `stopReason` records normal/error termination, `visibleTextReceived`/`textCharacters`/block counts describe response shape without printing its contents, and `inferenceSucceeded` requires visible text from a normal completion. `outputMatchedFixture` still tests exactly `OK`; a mismatch stays explicit as `fixtureStatus: mismatch`. A visible response that differs produces `status: passed_with_warning`, never an exact-fixture pass. Empty visible output or provider failure remains a failed inference. Safe variant labels distinguish `OK_with_punctuation`, `okay_variant`, `different_text`, and `no_visible_text`; no arbitrary response is surfaced.

Offline tests cover exact `OK`, `OK.`, `Okay`, and unrelated text containing the synthetic key. They verify that visible inference and exact fixture compliance stay separate and that arbitrary/key text is never echoed. No real request was made in the fix run. There is no reason to rotate or re-enter a key because of the old mismatch status. A single run of the same command after updating can collect the new response-shape diagnostics if needed; do not repeatedly rerun to force an exact `OK`.

Tim later posted a corrected diagnostic run: `status=passed_with_warning`, `inferenceSucceeded=true`, `generationAccepted=true`, `fixtureVariant=OK_with_punctuation`, usage 6+2=8 tokens, 777.832 ms. That establishes authenticated listing and visible inference for this project. It still does not verify native async job scheduling.

## Native async runtime check with one real generation

After the smoke check above, run once in the same key-bearing terminal:

```sh
CAR4_GEMINI_ALLOWANCE=free node experiments/omp-runtime/run.mjs gemini-runtime
```

This uses the pinned native `AsyncJobManager` (max 2 running) with cooperative job bodies. It starts two jobs, answers a local quick request while both are running, cancels the longer-held job before it can call the provider, then lets the remaining job perform one tiny Gemini generation (32 output tokens, 45 s deadline, max two generation requests; the cancel path should keep generation at one). Output is sanitized JSON: job statuses, quick latency, request counts, and usage totals. No key or model text is printed. An ignored local copy is written to `evidence/gemini-runtime-local.json`.

This verifies native job registration, responsiveness under load, targeted cancellation, and one real generation through a job body. It does **not** re-run the durable controller SQLite ledger, process-restart proof, SDK TaskTool/subagent path, or RPC surfaces; those remain covered by the labelled synthetic checks. Share only the sanitized JSON.

Verified local run (Tim, 28 November 2026): `status=passed`, `runtimeScenariosVerified=true`, one generation request, HTTP 200, usage 8+1=9 tokens, `quick.running=2` at capacity with `quickMs≈0.025`, job `car4-long` completed and `car4-cancel` cancelled before a second generation, elapsed ≈1694 ms. This is user-reported real provider evidence, not a synthetic fixture.

Offline fixtures:

```sh
node experiments/omp-runtime/run.mjs gemini-runtime-test
```

`evidence/gemini-runtime-synthetic.json` is synthetic and must not be treated as provider evidence.
