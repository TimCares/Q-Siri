# Q-Siri native voice prototype

All app code lives in this subdirectory. Native SwiftUI, iOS 17+, no package dependencies. This is a reviewable implementation candidate. Voice on hardware was proved in the earlier iPhone session. This build calls the Mac during a live conversation. `mac_ping` submits `test.ping`. `current_weather` submits `weather.current` with the place the user named and speaks only the Mac's result. `send_imessage` submits one confirmed `messages.send` after a short confirmation and a spoken yes. The voice writes the message. The Mac sends it only when one contact matches that name. `create_calendar_event` submits one confirmed `calendar.create` after the voice repeats the title, start, and end and hears yes. `create_note` submits one confirmed `notes.create` after the voice repeats the title and the text and hears yes. `create_reminder` submits one confirmed `reminders.create` after the voice repeats the title, and the time when one was given, and hears yes. `send_mail` submits one confirmed `mail.send` after the voice repeats who it is for, the subject, and the text and hears yes. A named person is looked up the same way an iMessage is. `open_request` submits `open.request` with the user's words and says a local file path only when the Mac result includes one. `list_open_requests` reads every current open request on the Mac, including ones from earlier in the day, and says each short status. A progress line is not a result. When a request finishes, fails, is stopped, or is interrupted, that outcome is sent to the live model. `stop_request` cancels the running open request once. A slow gateway call is polled off the microphone loop. The same Gemini function-call id keeps the same gateway request key.

## Spoken ping

Use this path when the Mac gateway is already running. Full gateway install: [`mac-gateway/README.md`](../mac-gateway/README.md).

1. On the Mac, export `QSIRI_GATEWAY_TOKEN` and `QSIRI_GEMINI_API_KEY`, then start `node mac-gateway/src/cli.mjs`. The ready line should include `"geminiKeyConfigured":true`. Publish it with `tailscale serve` as in the gateway notes. The phone uses the `https://….ts.net` origin.
2. Open this project in Xcode, select the iPhone, and Run.
3. Open settings (the slider button, top right) and enter the gateway URL and the gateway bearer. Leave the fallback session token empty. Close settings and tap Start conversation. The Mac mints the Live credential; the Gemini key is not pasted into the phone.
4. When the screen says Listening, say “Ping the Mac.” The job card must match the gateway: `Result: pong true` and `Ran 1 time`. The spoken reply should match that line. If the Mac is unreachable, the card says so.

If both gateway fields are empty, Start still accepts a pasted token from `python3 ios/tools/mint_token.py`. That fallback does not call the Mac. Filling in only one gateway field is refused.

## Spoken weather

Use the same Mac session as the spoken ping. The Mac needs outbound access to `wttr.in`.

1. Say “What's the weather in Berlin?” If you leave out the place, the voice should ask which city. The phone's location is not used.
2. The line under the status is the Mac result, for example `Berlin: 10°C, Patchy rain nearby, wind 13 km/h, humidity 95%.` The spoken reply should match that line. If the lookup fails or the Mac is unreachable, the line says so and the voice should not describe any weather.

This is current conditions only, not a forecast. A spoken weather request on a phone has not been run for this handoff yet.

## One confirmed calendar event

Use the same Mac session as the spoken ping. The gateway install notes say how Calendar's permission prompt works.

1. Start the voice session as in the spoken ping.
2. Say the title, the start, and the end.
3. Wait until the voice repeats all three. Say yes only if they are right.
4. The line under the status is the Mac result. A created event names the title and the times Calendar recorded. The same yes does not create a second event.

## One confirmed note, reminder, or email

Restart the gateway after this build, then rebuild Q-Siri. The gateway install notes say how the Notes, Reminders, Mail, and Contacts prompts work. This check does not create a real note, create a real reminder, or send a real email.

1. Start the voice session as in the spoken ping.
2. For a note, say the title and the text. For a reminder, say the title, and a time only if you want one. For an email, say who it is for, the subject, and the text.
3. Wait until the voice repeats those details. Say yes only if they are the same ones you said.
4. The line under the status is the Mac result. A created note or reminder says Notes or Reminders created it. An accepted email says Mail accepted the request and does not say the message was received. If nobody matches, or several people match, the line says so and nothing is sent.

The same yes does not do the thing twice. A later note, reminder, or email needs its own repeat and its own yes. The local check is `node --test mac-gateway/test-notes-mail-reminders.mjs`.

## One confirmed iMessage

Use the same Mac session as the spoken ping. There is no test-contact variable to set. The gateway install notes say how the Contacts and Messages prompts work.

1. Start the voice session as in the spoken ping.
2. Name the person and what the message is for. Do not dictate the wording.
3. Wait until the voice confirms that in one short sentence. Say yes.
4. The line under the status is the Mac result. An accepted send says Messages accepted the request and does not say the other person received it. The voice does not read the draft word for word. If nobody matches, or several people match, the line says so and nothing is sent.

The same yes does not send twice. A different message needs its own confirmation and yes. This does not read the inbox. A send from the phone waits until Tim tries it. The local check is `node --test mac-gateway/test-messages-send.mjs`.

## One open-ended request

Use the same Mac session. Say the request in your own words, for example a small page. The voice should say it has started and keep talking. `open_request` is declared non-blocking, so the microphone stays open and the conversation goes on while the Mac works.

While the job runs, the line under the status shows the Mac's own progress line, for example `Still running: write notes.txt, step 2 of 5.` A step or percent appears only when the worker sent one. Until the first progress line arrives, the line stays `Working on that.` The voice hears a progress line at most once every 15 seconds, never the same line twice, and not in the first 15 seconds. Each one is a tool update that says the job is still running. It waits until nobody is talking. A percent of 100 is still running. When the worker exits, the line and the voice give the real result: a local file path only after that file exists, or the failure. The last progress line is not repeated as the result.

A spoken request on a phone has not been run for this handoff yet. Non-blocking calls with progress updates are documented for `gemini-3.8-live`, but this build has not run them in a live session.

## Spoken stop

Restart the gateway after this build so `POST /v1/open-requests/:id/cancel` is loaded. Rebuild the iPhone app so the session setup includes `stop_request`.

While an open request is running, say stop. The phone calls that cancel once. The line under the status, and the voice, say `The request was stopped.` They do not say the work finished, and they do not name a file. If nothing is running, they say `Nothing is running.` The microphone stays open. Weather, a message, a calendar event, a note, a reminder, and an email are not cancelled, and nothing is sent.

A spoken stop on a phone has not been run for this handoff. The Mac path is covered by `node --test mac-gateway/test-open-cancel.mjs` and `node --test site-worker/fixture.mjs`.

## Same open request after the phone loses the Mac

Rebuild the iPhone app after this change. The gateway already serves `GET /v1/jobs/:id` and accepts a second `open.request` while one is running, so this branch does not require a gateway restart unless the running process is older than those routes. Do not send a message. Do not run this on a phone for this handoff.

1. Start an open request and leave it running.
2. Drop the phone's connection to the Mac, or stop the voice session and tap Start again.
3. The line under the status is that same job's real status. The phone does not send the words a second time. `executionCount` stays the same.
4. While that job is still running, say a different request. The phone posts those new words as their own job. The first job keeps running, and its `executionCount` stays the same.
5. When a job is already finished, Start does not run it again. A later new request can start. With nothing running, Start is unchanged.

Local result: go for the reconnect check and for a second posted request while the first is still running. `node --test mac-gateway/test-open-resume.mjs` covers both, with no phone and no live model. No-go for a phone session: this was not run on a phone and was not run with a live model. Xcode was not run.

## Each open request's result when two are running

Rebuild the iPhone app after this change. The gateway is unchanged. Do not send a message. Do not run this on a phone for this handoff.

The phone keeps every open request that is still running, oldest first, not only the latest. The list survives a new Start. An id saved by the earlier one-id build is read into the list.

1. Start one open request and leave it running. Say a second, different request. Both jobs are now remembered. The first is not posted again, and its `executionCount` stays the same.
2. When either job finishes, the voice gets that job's own result in reply to the `open_request` call that started it. A file path is said only when the completed result has `previewPath`. A failure, a stop, or an interruption is said as that, not as success and not as the last progress line. The other job stays remembered and keeps running.
3. Drop the connection, or stop the voice session and tap Start. Every remembered job is read by its id. No words are posted again. A job that finished in the meantime is said once the new session is ready, as a text turn starting `Mac update:`, because its original call belongs to the earlier session.
4. Say stop. The newest running job is cancelled once. The others keep running.

Local result: go without a phone. `node --test mac-gateway/test-open-many.mjs` runs two held jobs on the real gateway, with no live model, and checks that both are remembered, that the first is posted once with `executionCount` 1, that a lost check reads both ids without posting, and that completed with a real file, completed without a file, failed, and stopped each give the line `describeOpen` says. Interrupted is covered by `test-restart.mjs`. The app builds for the iOS 27.2 simulator with Xcode 27.2. Not measured: a phone session, a live model saying two results, and whether `gemini-3.8-live` speaks a `Mac update:` text turn sent after setup.

## Install on Tim’s iPhone

1. Open `ios/QSiri.xcodeproj` in Xcode 27.2. Select the QSiri scheme, Signing & Capabilities, your existing development team, and a unique bundle identifier if needed. No paid account purchase is required by this project. Use the existing signing access available to you.
2. Connect/unlock the iPhone 17 Pro running iOS 27.2, trust the Mac, and enable Developer Mode if requested. Select the phone as the run destination and Run. Resolve any compiler/signing error before proceeding; save exact diagnostics without credentials.
3. First verify the existing Gemini project can use `gemini-3.8-live` in [Google AI Studio Live](https://aistudio.google.com/live?model=gemini-3.8-live). Sponsor/worker-model access does not prove Live entitlement. Do not buy access or raise quotas. If unavailable, stop live testing and report that restriction.
4. Skip this step when the spoken ping path above is configured. Otherwise, in a local Mac terminal run `python3 ios/tools/mint_token.py`. Enter an existing Gemini API key only at its hidden terminal prompt. It is sent via HTTPS to Google to mint a single-use, model-scoped, ten-minute token. Nothing is written to disk. The ephemeral token is copied to the clipboard; paste it into the app’s secure field and tap Start within 60 seconds. Use Universal Clipboard or another secure local device transfer. The permanent key must never be pasted into the app, task comments, source, command arguments, or logs. The helper has no server/listener and performs no purchase/quota configuration.
5. Allow microphone access. `Setup accepted` proves that this WebSocket setup was accepted. `Live` starts microphone streaming. Speak and verify actual returned audio separately. The token field clears on Start; a new token is needed after Stop or a failed attempt. Clear the clipboard after transfer. Do not share tokens or screenshots containing them.
6. Stop ends capture, playback and network. Diagnostics contain route names, timing and lifecycle events, not audio/transcripts/token/error bodies. Share diagnostics through the app’s Share control after each route. Audio is sent to Google during an active session; use non-sensitive test sentences.

For build checks on an unrestricted development Mac:

```sh
xcodebuild -project ios/QSiri.xcodeproj -scheme QSiri -configuration Debug \
  -destination 'generic/platform=iOS' -derivedDataPath ios/build CODE_SIGNING_ALLOWED=NO build
python3 -m unittest discover -s ios/tools -p 'test_*.py'
```

The current agent sandbox prevents Xcode loading CoreSimulator and prevents direct Swift type-checking. A successful local build and signed-device launch are still required.

## Screen states in the Simulator

A Debug build can show one screen state without a gateway, for layout checks and screenshots. Launch with `-layoutDemo` and one of `idle`, `connecting`, `listening`, `speaking`, `job-running`, `job-running-two` (two requests running), `two-jobs` (one done, one running), `job-failed`, `stopped`, `stopped-error`:

```bash
xcrun simctl launch booted labs.cares.QSiriPrototype -layoutDemo job-failed
```

Release builds ignore the flag. The runtime line and logs are in settings, not on the main screen.

## Behavior and deliberate limits

- `AVAudioEngine` voice processing plus `.playAndRecord` / `.voiceChat`; speaker default, Bluetooth HFP input/output available. Microphone converts to mono PCM16 LE at 16 kHz; Gemini output plays at 24 kHz. A2DP-only playback is intentionally not selected for the two-way AirPods test.
- Automatic server voice activity detection controls response endpointing/barge-in. On `interrupted`, queued output is cleared while capture continues. Bounded upload/playback buffering stops rather than accumulating stale conversation audio.
- Audio route changes, interruptions and media-service resets stop the session with a visible reason; select/check the route and restart with a fresh token. Automatic route recovery, session resumption and reconnect are not implemented. Eight-minute local limit bounds each test session. It does not impose an account spending cap.
- Background audio mode requests continued audio while locked. Actual lock-screen behavior remains untested. No background start, wake word or always-listening behavior.
- Latency log: last locally voiced packet (RMS threshold 0.015, silence confirmation 300 ms) to estimated first device playback of each model turn. Playback completion minus first buffer duration estimates onset. This includes endpoint/network/server delay but is **not a calibrated acoustic measurement**: background noise, quiet speech, echo and Bluetooth buffering can bias it. Record observer-measured audible latency alongside it. No latency acceptance threshold has been agreed.

## Official references checked 2026-11-28

- [Gemini 3.8 Live model](https://aistudio.google.com/docs/models/gemini-3.8-live): current documented Live model; actual project availability remains to be verified.
- [Live audio formats](https://aistudio.google.com/docs/live-api) and [WebSocket protocol](https://aistudio.google.com/api-reference/live/bidi-generate-content).
- [Ephemeral tokens](https://aistudio.google.com/docs/live-api/ephemeral-tokens): token Authorization scheme, single-use lifetime.
- Apple [voice processing](https://developer.apple.com/documentation/avfaudio/avaudioionode/setvoiceprocessingenabled(_:)) and [Bluetooth HFP routing](https://developer.apple.com/documentation/avfaudio/avaudiosession/categoryoptions-swift.struct/allowbluetoothhfp).

Use [the device test protocol](docs/device-tests.md) for the required evidence. Until those checks pass, the recommendation is **no-go for Mac integration**.

## Token helper troubleshooting

Rerun the current `python3 ios/tools/mint_token.py` from the repo root if the older helper said only “Token creation/copy failed.” It now reports the failed stage without echoing credentials, provider response bodies or raw exception text:

- HTTP 400/401: check the copied existing API key; 400 may also mean invalid request configuration, so report the numeric code.
- HTTP 403: check existing API/application restrictions and project permission; no billing change is implied by this code alone.
- HTTP 404: report the code so the token endpoint/API version can be checked.
- HTTP 429: current quota/rate limit; do not buy access or increase quota.
- TLS certificate verification: repair the local Python certificate trust setup; never disable HTTPS verification.
- Clipboard failure: Google created a token but it was not copied; use a local signed-in macOS terminal and mint a fresh one.

A listed AI Studio key or Tier 1 project does not alone verify token creation or a Live session. Share only the fixed helper diagnostic, never keys or tokens.

### Ephemeral-token wire compatibility fix

The SDK-facing `liveConnectConstraints` name must be converted to the REST field `bidiGenerateContentSetup`. The helper now sends the model/audio constraints there with an explicit field mask. The initial helper used the SDK name directly, a request-schema defect that can cause HTTP 400. Actual retry success is still required.

The ephemeral flow now follows Google's current SDK implementation: `v1alpha/auth_tokens` and `v1alpha.GenerativeService.BidiGenerateContentConstrained`, with `Authorization: Token …`. The high-level guide currently describes v1beta, but the SDK explicitly selects the constrained method and warns that ephemeral support is v1alpha only. Sources: [token conversion](https://github.com/googleapis/python-genai/blob/main/google/genai/_tokens_converters.py), [token setup flattening](https://github.com/googleapis/python-genai/blob/main/google/genai/tokens.py), [Live connection](https://github.com/googleapis/python-genai/blob/main/google/genai/live.py). Rebuild the iOS app before using tokens from this corrected helper. No credential or billing change is required for this code correction.

## Setup accepted, but no voice response

Setup acceptance proves token authentication and session setup, not microphone delivery. The app now labels Simulator versus iOS-on-Mac versus physical iOS. A Mac permission prompt is consistent with a host/simulator run, not proof of iPhone microphone access.

For the required test, connect/unlock the iPhone, trust the Mac, and select that actual phone under Xcode's device destinations (not an iPhone Simulator). Build/run there, mint/paste a new token, speak a short sentence, then pause for three seconds. Share 10–15 seconds of diagnostics after Start.

For Simulator-only troubleshooting, choose Simulator → I/O → Audio Input → System or the intended Mac microphone, and Audio Output → the intended Mac output. Check host microphone permission. See [Apple's Simulator audio settings](https://developer.apple.com/documentation/xcode/configuring-a-simulator-for-your-environment). Simulator results never count as iPhone/AirPods proof.

Every two seconds diagnostics now report cumulative converted microphone packets consumed by the uploader, successful upload bytes, peak microphone RMS in dBFS for that interval, received server messages/audio bytes, playback-completed chunks, and queued seconds. No conversation content is logged. Zero packets points to capture/conversion; increasing uploads with peak stuck at -120 dBFS means silence; rising `queued` with `played=0` means the player path is stale (AirPods HFP settle) — rebuild reconnects the player before the first chunk after a graph restart. Positive upload counts prove client sends completed, not that the server recognized speech.

## Developer Mode missing on the iPhone

Apple says the switch appears only after initiating pairing with Xcode (or a previous pairing). An iOS update is not the first step just to expose it:

1. Connect the unlocked phone directly to the Mac with a data-capable USB cable; approve Trust prompts.
2. In Xcode open Device Hub (or Window → Devices and Simulators in versions using that name), select the actual phone and start/complete pairing. If absent, check whether Finder sees the phone and try another data cable/port.
3. On the phone open Settings → Privacy & Security → Developer Mode, enable it, restart and confirm Enable after unlocking.
4. Select the actual phone as the QSiri run destination, choose your existing signing team and Run. Follow any explicit Xcode platform-support/version error if one appears rather than updating speculatively.

[Apple's Developer Mode instructions](https://developer.apple.com/documentation/xcode/enabling-developer-mode-on-a-device).

A reported Simulator run showed `engine=false`, zero converted packets and zero uploads despite accepted Gemini setup. The app now rejects that stopped-engine startup and monitors for subsequent engine stops; it no longer leaves that failure showing Live. This improves failure reporting, not proof of recovery. Hardware format changes can stop the engine according to [Apple's engine notification documentation](https://developer.apple.com/documentation/foundation/nsnotification/name-swift.struct/avaudioengineconfigurationchange); the exact reason for this Simulator engine stopping remains unconfirmed.

## Physical AirPods regression (2026-11-28)

Tim reports audible conversation on iPhone/iOS 27.2 with both microphone and playback routed through AirPods. After the 20-second playback-buffer and one-shot graph restart, a longer AirPods session completed nine turns without the earlier mid-speech generic failure; latency estimates stayed about 1.1–1.5 s. First Start after rebuild still failed once: graph restarted, then `AVAudioSessionRouteChangeNotification` stopped the session before any microphone upload. Second Start worked. Diagnostics previously accumulated across Starts.

Current client behavior: clear diagnostics on each Start; ignore route-change stops until the first microphone packet (8-second settle timeout); allow one additional graph restart after a settle-time route label change when capture format is unchanged. After Live, route/interruption events still stop the session. No automatic network reconnect. Built-in mic/speaker ten-turn baseline and deliberate disconnect/lock matrix remain required before any Mac go recommendation.

Rebuild, mint a fresh token, and test one cold AirPods Start (expect recovery or a clear 8-second timeout). Then disconnect AirPods and run the built-in mic/speaker ten-turn baseline. Share only the new-session diagnostics.
