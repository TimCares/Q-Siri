# Physical-device test protocol and results

Hardware reported by Tim: iPhone 17 Pro, iOS 27.2, “air pods 3 pro” (interpreted as AirPods Pro 3; confirm in device Settings). Gemini Live access is being arranged by Tim. No live sessions have been attempted by the agent. No physical results yet.

## Run order

1. Build/sign/install using `../README.md`. Record commit, Xcode/iOS versions, model, network type, and AirPods firmware. Verify the existing project’s Live entitlement before a session; no purchases or quota increases.
2. Turn Bluetooth off/disconnect AirPods for baseline. Start a fresh session. Confirm diagnostics show built-in microphone and speaker. Have a second observer measure end-of-speech to first audible response with an external recording or stopwatch; screen recording may change audio routing, so record any use of it. Record the app estimate separately. Use non-sensitive speech.
3. Complete ten short user/assistant exchanges with increasing turn numbers. Suggested sequence: greeting, simple arithmetic, weather-independent fact, follow-up, ask for three-item list, ask a longer story, interrupt that story with “stop, say hello instead,” follow-up correction, soft-spoken sentence, goodbye. Record misunderstood/missing speech, echo/self-triggering, stutter/dropouts and whether interruption clears old speech.
4. During a separate active session connect AirPods. Record stop reason, whether both microphone/playback stop, and any unexpected speaker spill. Restart and verify **both** input and output route names are AirPods; hearing output alone does not prove AirPods microphone use.
5. Repeat ten exchanges on AirPods; retain separate route-specific diagnostics and observer timing.
6. On each route: interrupt at least twice; lock screen mid-conversation and continue talking for 30 seconds; unlock; change route/disconnect during assistant speech; simulate network loss; Stop; attempt denied microphone permission through Settings. Record whether audio continues on lock, stops on route change/loss/Stop, and whether fresh Start recovers. Ensure no microphone indicator remains after Stop. Interrupted calls should stop explicitly; background lock is intended to continue, pending hardware proof.
7. Save results below and share diagnostics in CAR-3. Do not upload keys, tokens or personal conversation audio. Redact personal Bluetooth device names if necessary.

## Ten-turn results (all cells pending hardware)

| Turn | Built-in app estimate ms | Built-in audible ms / quality | AirPods app estimate ms | AirPods audible ms / quality |
| --- | --- | --- | --- | --- |
| 1 | pending | pending | pending | pending |
| 2 | pending | pending | pending | pending |
| 3 | pending | pending | pending | pending |
| 4 | pending | pending | pending | pending |
| 5 | pending | pending | pending | pending |
| 6 | pending | pending | pending | pending |
| 7 | pending | pending | pending | pending |
| 8 | pending | pending | pending | pending |
| 9 | pending | pending | pending | pending |
| 10 | pending | pending | pending | pending |

Report median, range and number of valid estimates for each route; exclude missing/overlapped endpoints and describe exclusions. Keep observer measurements distinct from app estimates.

| Scenario | Built-in | AirPods |
| --- | --- | --- |
| Ten audible exchanges and correct input route | untested | untested |
| Talking over assistant / stale output cleared | untested | untested |
| Route change/disconnect / explicit stop / fresh restart | untested | untested |
| Screen lock / unlock while active | untested | untested |
| Permission denied / enable and restart | untested | untested |
| Network loss / Stop releases microphone | untested | untested |

## Decision

No-go for Mac integration until signed-device launch, Live setup/audio, both ten-turn runs, interruption, route/disconnect and lock tests have measured evidence. Discuss whether explicit stop/restart on route change is acceptable before expanding scope. No numeric latency target was supplied; agree one after baseline measurement instead of inventing a pass threshold.
