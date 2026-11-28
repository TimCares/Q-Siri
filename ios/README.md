# Q-Siri native voice prototype

All app code lives in this subdirectory. Native SwiftUI, iOS 17+, no package dependencies. This is a reviewable implementation candidate, **built successfully by Tim; voice behavior is not yet proved on hardware**. No Mac execution or tools are implemented.

## Install on Tim’s iPhone

1. Open `ios/QSiri.xcodeproj` in Xcode 27.2. Select the QSiri scheme, Signing & Capabilities, your existing development team, and a unique bundle identifier if needed. No paid account purchase is required by this project. Use the existing signing access available to you.
2. Connect/unlock the iPhone 17 Pro running iOS 27.2, trust the Mac, and enable Developer Mode if requested. Select the phone as the run destination and Run. Resolve any compiler/signing error before proceeding; save exact diagnostics without credentials.
3. First verify the existing Gemini project can use `gemini-3.8-live` in [Google AI Studio Live](https://aistudio.google.com/live?model=gemini-3.8-live). Sponsor/worker-model access does not prove Live entitlement. Do not buy access or raise quotas. If unavailable, stop live testing and report that restriction.
4. In a local Mac terminal run `python3 ios/tools/mint_token.py`. Enter an existing Gemini API key only at its hidden terminal prompt. It is sent via HTTPS to Google to mint a single-use, model-scoped, ten-minute token. Nothing is written to disk. The ephemeral token is copied to the clipboard; paste it into the app’s secure field and tap Start within 60 seconds. Use Universal Clipboard or another secure local device transfer. The permanent key must never be pasted into the app, task comments, source, command arguments, or logs. The helper has no server/listener and performs no purchase/quota configuration.
5. Allow microphone access. `Setup accepted` proves that this WebSocket setup was accepted. `Live` starts microphone streaming. Speak and verify actual returned audio separately. The token field clears on Start; a new token is needed after Stop or a failed attempt. Clear the clipboard after transfer. Do not share tokens or screenshots containing them.
6. Stop ends capture, playback and network. Diagnostics contain route names, timing and lifecycle events, not audio/transcripts/token/error bodies. Share diagnostics through the app’s Share control after each route. Audio is sent to Google during an active session; use non-sensitive test sentences.

For build checks on an unrestricted development Mac:

```sh
xcodebuild -project ios/QSiri.xcodeproj -scheme QSiri -configuration Debug \
  -destination 'generic/platform=iOS' -derivedDataPath ios/build CODE_SIGNING_ALLOWED=NO build
python3 -m unittest discover -s ios/tools -p 'test_*.py'
```

The current agent sandbox prevents Xcode loading CoreSimulator and prevents direct Swift type-checking. A successful local build and signed-device launch are still required.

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

Every two seconds diagnostics now report cumulative converted microphone packets consumed by the uploader, successful upload bytes, peak microphone RMS in dBFS for that interval, received server messages/audio bytes, and playback-completed chunks. No conversation content is logged. Zero packets points to capture/conversion; increasing uploads with peak stuck at -120 dBFS means silence; nonzero received audio without playback completions points to the playback path. Positive upload counts prove client sends completed, not that the server recognized speech. This instrumentation still needs a rebuild and actual run before drawing conclusions.

## Developer Mode missing on the iPhone

Apple says the switch appears only after initiating pairing with Xcode (or a previous pairing). An iOS update is not the first step just to expose it:

1. Connect the unlocked phone directly to the Mac with a data-capable USB cable; approve Trust prompts.
2. In Xcode open Device Hub (or Window → Devices and Simulators in versions using that name), select the actual phone and start/complete pairing. If absent, check whether Finder sees the phone and try another data cable/port.
3. On the phone open Settings → Privacy & Security → Developer Mode, enable it, restart and confirm Enable after unlocking.
4. Select the actual phone as the QSiri run destination, choose your existing signing team and Run. Follow any explicit Xcode platform-support/version error if one appears rather than updating speculatively.

[Apple's Developer Mode instructions](https://developer.apple.com/documentation/xcode/enabling-developer-mode-on-a-device).

A reported Simulator run showed `engine=false`, zero converted packets and zero uploads despite accepted Gemini setup. The app now rejects that stopped-engine startup and monitors for subsequent engine stops; it no longer leaves that failure showing Live. This improves failure reporting, not proof of recovery. Hardware format changes can stop the engine according to [Apple's engine notification documentation](https://developer.apple.com/documentation/foundation/nsnotification/name-swift.struct/avaudioengineconfigurationchange); the exact reason for this Simulator engine stopping remains unconfirmed.

## Physical AirPods regression (2026-11-28)

Tim reports audible conversation on iPhone/iOS 27.2 with both microphone and playback routed through AirPods. Three app playback-onset estimates were 1209, 1327 and 1231 ms (median 1231 ms); these remain uncalibrated local estimates. The session then stopped during speech; the app itself stayed running. This is partial hardware evidence, not the required ten-turn run.

The initial four-second output queue could terminate faster-than-playback server bursts. The queue now permits up to 20 seconds (still bounded, immediately cleared on barge-in); overflow, invalid audio, JSON decoding and network receive errors have separate messages. Queue duration is included in diagnostics. Overflow is a hypothesis for the reported stop until a new run distinguishes it.

For initial AirPods negotiation, an engine that stops before any microphone upload or received audio gets one restart only if the route and capture format are unchanged. Format/route changes or failed recovery stop explicitly; no automatic network reconnect occurs. Status remains Starting audio until the first microphone packet upload completes. This replaces the immediate-start guard described above. Initial graph recovery needs hardware verification.

Rebuild and test a fresh AirPods session: verify first-start recovery if needed, request an approximately ten-second spoken answer, interrupt it, then complete three exchanges. Share the final diagnostics including queued seconds and any specific failure. Afterwards run the full built-in baseline before the complete AirPods test matrix.
