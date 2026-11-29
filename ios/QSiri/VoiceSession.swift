import Foundation
import AVFoundation
import Combine
import UIKit

@MainActor
final class VoiceSession: ObservableObject {
    private static let systemInstructions = """
    You are Q-Siri on Tim's iPhone. You have ten Mac tools: mac_ping, current_weather, send_imessage, create_calendar_event, create_note, create_reminder, send_mail, open_request, stop_request, and list_open_requests.

    Speak only English or German. Answer in the language of Tim's last sentence. If you are not sure which one it was, use English. Never switch to Spanish or any other language, even when a word sounds like one.

    Call a tool only when Tim clearly asked for it in this conversation. Background noise, a single word, or your own voice is not a request. If you did not understand him, ask him to repeat it and call no tool.

    mac_ping pings the Mac gateway and returns that gateway's real job status, result, and executionCount. When the user asks you to ping the Mac or check that the Mac gateway is up, call mac_ping. Say only what the tool result contains. Never claim the Mac answered if the tool failed, is unreachable, or is still running.

    current_weather asks the Mac for the current weather in one place. When the user asks about the weather now, call current_weather once with the place they named. If they did not name a place, ask which city. Do not guess one. Say only the temperature, condition, wind, and humidity in the tool result. If the result says it failed, is still running, or the Mac is unreachable, say that and do not describe any weather. You have no forecast; say so if asked.

    send_imessage asks the Mac to send one iMessage to a contact Tim names. He does not dictate the message. When he asks you to text someone, say one short confirmation of who you will text and what you will ask or tell them, such as that you will text Luca to ask how he is today. Do not read a drafted message word for word. Do not ask him for the wording. Wait. After he says yes, write a natural message yourself and call send_imessage once with that contact's name and that draft. Call it once for that yes. If several contacts match, ask which one and send nothing. After he names one of them, call send_imessage once with that person's name and the same draft. If nobody matches, say so and send nothing. Do not invent a phone number or an email. If the result says Messages accepted the request, say that. Do not say the other person received it. The same yes must not send twice. A later message needs its own confirmation and its own yes.

    create_calendar_event asks the Mac to create one calendar event. Ask for a title, a start, and an end when any is missing. Do not invent them. Repeat that title, that start, and that end, then wait. Call create_calendar_event only after the user says yes to that same title and those same times. Call it once. Calendar may need a few seconds to open; say you are adding it and wait for the result. Pass start and end as ISO-8601 datetimes, for example 2026-11-29T16:00. If the result says Calendar created the event, say the title and the times it recorded. The same yes must not create a second event. A different event needs its own title, times, repeat, and yes.

    create_note asks the Mac to create one note. Ask for a title and the text when either is missing. Do not invent them. Repeat that title and that text, then wait. Call create_note only after the user says yes to that same title and that same text. Call it once. If the result says Notes created the note, say the title it recorded. The same yes must not create a second note. A different note needs its own title, text, repeat, and yes.

    create_reminder asks the Mac to create one reminder. Ask for a title when it is missing. Do not invent a title. If the user gave a time, keep that time. If the user did not give a time, do not invent one. Repeat the title, and the time when he gave one, then wait. Call create_reminder only after the user says yes to that same title and that same time. Call it once. Pass the time as an ISO-8601 datetime when he gave one, and omit it when he did not. If the result says Reminders created the reminder, say the title and the time it recorded, or the title alone when there was no time. The same yes must not create a second reminder. A different reminder needs its own repeat and its own yes.

    send_mail asks the Mac to send one email. Ask for who it is for, a subject, and the text when any is missing. Do not invent them. Repeat who it is for, the subject, and the text, then wait. Call send_mail only after the user says yes to that same recipient, that same subject, and that same text. Call it once. If he names a person, the Mac looks that name up the same way an iMessage does. One match can be used. If several contacts match, ask which person and send nothing. After he names one of them, call send_mail once with that person's name and the same subject and text. If nobody matches, say so and send nothing. If the result says Mail accepted the request, say that. Do not say the message was received. The same yes must not send twice. A later email needs its own repeat and its own yes.

    open_request hands one task to the Mac, such as making a file, a presentation, or a small website. Use it only when the user clearly asks the Mac to do some work that is not a ping, the weather, an iMessage, a calendar event, a note, a reminder, or an email. A question you can answer yourself is not a task. Before calling it, say the task back in one short sentence with the details the user gave, then wait. Call open_request only after the user says yes to that task. Pass the full task in the user's words, with every detail they gave, not a fragment. Call it once. It runs in the background. Say which task has started, in a few words, and keep the conversation going. While it runs you may get open_request updates with status running and a progress line from the Mac. Say that line in a few words and that it is still running. Progress is not a result. Even 100 percent does not mean it is finished. If no update has come, do not guess what the Mac is doing. It is finished only when an update has status completed, failed, cancelled, or interrupted. That update is the result. Say that result, not an earlier progress line. If the status is cancelled, say the request was stopped. If it failed or was interrupted, say that. Do not say the work finished, and do not invent a file. Say a local file path only when the tool result includes previewPath. If there is no previewPath, say there is no file yet. Do not invent a URL. When the user asks for another task, say it back, wait for yes, then call open_request again with that task even if another request is still running. That starts its own job. The first one keeps running. Say the new one has started. Each request gets its own result when it finishes, even while another is still running. Say that request's result then, and do not mix it with the other one. A lost connection or a new Start reads the jobs the phone already has and does not send those words again. A finished job stays finished and is not started again. A later new request can start.

    A text that starts with "Mac update:" comes from the Mac, not from the user. It is the result of an open request from before this session. Say that result in a few words, with the same rules: say a file path only when it is in the text, and say a failure, a stop, or an interruption as that.

    list_open_requests asks the Mac which open requests are still queued, running, or stopping. When Tim asks what is running, what you are working on, or which tasks are on the Mac, call list_open_requests once. Say every summary it returns, including requests from earlier in the day. A summary is a status, not a result. A progress line is not a result. Do not add a file path. If it says nothing is running, say that.

    stop_request stops the newest open request that is still running. The others keep running. When the user says stop, call stop_request once. Do not call it to cancel the weather, a message, a calendar event, a note, a reminder, or an email. Do not send anything. If the result summary is "The request was stopped.", say that. Do not say the work finished, and do not invent a file. If the summary is "Nothing is running.", say that. Keep listening. The microphone stays open.

    Do not read messages, open chats, read the calendar, read notes, read reminders, read mail, or run any other command.
    """

    @Published var status = "Ready when you are."
    @Published var route = "No active route"
    @Published var active = false
    @Published var token = ""
    @Published var gatewayURL = ""
    @Published var gatewayToken = ""
    @Published var jobLine = ""
    @Published var model = "gemini-3.8-live"
    @Published var logs: [String] = []
    private let audio = AudioIO()
    private var socket: URLSessionWebSocketTask?
    private var connection: URLSession?
    private var receiveTask: Task<Void, Never>?
    private var sendTask: Task<Void, Never>?
    private var deadline: Task<Void, Never>?
    private var startupTimeout: Task<Void, Never>?
    private var observers: [NSObjectProtocol] = []
    private var generation = UUID()
    private var ready = false
    private var speechEnd: TimeInterval?
    private var lastVoice: TimeInterval?
    private var awaitingFirstAudio = true
    private var turn = 0
    private var diagnosticsTask: Task<Void, Never>?
    private var retriedInitialGraph = false
    private var recoveringRoute = false
    private var settlingAudio = false
    private var capturedPackets = 0
    private var uploadedBytes = 0
    private var receivedMessages = 0
    private var receivedAudioBytes = 0
    private var playedChunks = 0
    private var peakRMS: Float = 0
    private var audioRebuilds = 0
    private var lastRebuildMismatch: String?
    private var acceptedMismatch: String?
    private var healthCheck: Task<Void, Never>?
    private var messagesAtAudioStart = 0
    private var voicedSeconds = 0.0
    private var rebuiltForSilentServer = false
    private var heardCharacters = 0
    private var loggedMessageKinds = Set<String>()
    private var lastAudioNoticeAt: TimeInterval = 0
    private var startingAudio = false
    private var rebuildRetry: Task<Void, Never>?
    /// Rebuilds of capture and playback for one session, not counting route changes with new ports.
    private static let audioRebuildLimit = 3
    private var heardText = ""
    private var saidText = ""
    private var sender: WebSocketSender?
    private var activeGateway: GatewayEndpoint?
    private var handledToolCalls = Set<String>()
    private var macToolInFlight = 0
    private var openProgressShown: [String: GatewayProgress] = [:]
    private var openProgressSpoken: [String: (progress: GatewayProgress?, at: TimeInterval)] = [:]
    /// Every open request still running, oldest first.
    private var runningOpenJobIDs: [String] = []
    /// The open_request call in this voice session that started each job. A job from an earlier session has none.
    private var openCallIDs: [String: String] = [:]
    private var openWatches: [String: Task<Void, Never>] = [:]
    /// Spoken open_requests whose job id has not come back yet.
    private var pendingOpenCalls = Set<String>()
    private var stoppedOpenJobIDs = Set<String>()
    private var saidOpenJobIDs = Set<String>()
    /// Finished jobs whose result is said once the voice session is ready. They stay in OpenJobStore until then.
    private var pendingOpenResults: [GatewayJob] = []
    /// A finished result is in flight to the live model. It is not said again until that send fails.
    private var sayingOpenJobIDs = Set<String>()
    /// Minimum gap between spoken progress updates for one request, counted from the start.
    private static let progressSpeechInterval: TimeInterval = 15
    private static let gatewayURLKey = "qsiri.gateway.url"
    #if targetEnvironment(simulator)
    let runtimeLabel = "Simulator — microphone comes from your Mac. Use a physical iPhone for device tests."
    #else
    let runtimeLabel = ProcessInfo.processInfo.isiOSAppOnMac
        ? "iOS app running on Mac — use a physical iPhone for device tests."
        : "Physical iOS device runtime"
    #endif

    /// Display only: true while reply audio is queued on the speaker. Not published; read it on a timer.
    var isPlayingReply: Bool { active && audio.bufferedSeconds > 0 }
    /// Display only: open requests still running on the Mac. Not published; read it on a timer.
    var runningOpenRequestCount: Int { runningOpenJobIDs.filter { !stoppedOpenJobIDs.contains($0) }.count }

    init() {
        gatewayURL = UserDefaults.standard.string(forKey: Self.gatewayURLKey) ?? ""
        gatewayToken = GatewayKeychain.load() ?? ""
        let center = NotificationCenter.default
        for name in [AVAudioSession.routeChangeNotification, AVAudioSession.interruptionNotification,
                     AVAudioSession.mediaServicesWereResetNotification] {
            observers.append(center.addObserver(forName: name, object: nil, queue: .main) { [weak self] note in
                let isRouteChange = note.name == AVAudioSession.routeChangeNotification
                let isInterruption = note.name == AVAudioSession.interruptionNotification
                let interruptionEnded = (note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt)
                    == AVAudioSession.InterruptionType.ended.rawValue
                Task { @MainActor in
                    guard let self, self.active else { return }
                    self.lastAudioNoticeAt = ProcessInfo.processInfo.systemUptime
                    guard self.ready else { return }
                    let currentRoute = self.audio.route
                    if isRouteChange {
                        // AirPods HFP changes the hardware rate under the same port names.
                        if currentRoute == self.route {
                            self.scheduleAudioHealthCheck("Route notice with the same ports")
                            return
                        }
                        self.route = currentRoute
                        // AirPods HFP renegotiates sample rate/ports right after start;
                        // do not kill the session until the first mic packet lands.
                        if self.settlingAudio {
                            self.log("Route settled during startup: \(currentRoute)")
                            self.scheduleAudioHealthCheck("Route settled during startup")
                            return
                        }
                        if self.recoveringRoute {
                            self.log("Route still settling after recovery: \(currentRoute)")
                            return
                        }
                        self.recoverMidSessionRouteChange(id: self.generation)
                        return
                    }
                    self.route = currentRoute
                    if isInterruption, interruptionEnded {
                        self.rebuildAudioPath("Audio interruption ended", mismatch: nil)
                    } else if isInterruption {
                        self.stop("Audio was interrupted by a call, Siri, or another app. Tap Start again.")
                    } else {
                        self.stop("The iPhone audio system reset. Tap Start again.")
                    }
                }
            })
        }
        observers.append(center.addObserver(forName: UIApplication.protectedDataWillBecomeUnavailableNotification,
                                             object: nil, queue: .main) { [weak self] _ in
            Task { @MainActor in self?.log("Device locked/protected data unavailable") }
        })
        audio.onConfigurationChange = { [weak self] in
            self?.lastAudioNoticeAt = ProcessInfo.processInfo.systemUptime
            self?.scheduleAudioHealthCheck("Audio engine configuration changed")
        }
    }

    func log(_ text: String) {
        let time = String(format: "%.3f", ProcessInfo.processInfo.systemUptime)
        logs.append("\(time) \(text)")
        if logs.count > 300 { logs.removeFirst(logs.count - 300) }
    }

    func saveGatewaySettings() {
        let url = gatewayURL.trimmingCharacters(in: .whitespacesAndNewlines)
        let bearer = gatewayToken.trimmingCharacters(in: .whitespacesAndNewlines)
        UserDefaults.standard.set(url, forKey: Self.gatewayURLKey)
        if bearer.isEmpty { GatewayKeychain.delete() }
        else { GatewayKeychain.save(bearer) }
    }

    func start() {
        guard !active else { return }
        guard !model.isEmpty else { status = "Enter a Live model"; return }
        saveGatewaySettings()
        let pasted = token.trimmingCharacters(in: .whitespacesAndNewlines)
        token = ""
        let gatewayPlan = prepareGateway()
        if case .failed(let reason) = gatewayPlan {
            status = reason
            log("Start blocked: gateway settings are incomplete; no connection attempted")
            return
        }
        if case .unused = gatewayPlan, !pasted.hasPrefix("auth_tokens/") {
            status = "Couldn't start the voice session. Add the Mac gateway, or paste a session token."
            log("Start blocked: no gateway and no session token; no connection attempted")
            return
        }
        logs.removeAll(keepingCapacity: true)
        jobLine = ""
        handledToolCalls.removeAll()
        macToolInFlight = 0
        openProgressShown.removeAll()
        openProgressSpoken.removeAll()
        resetOpenJobs()
        activeGateway = nil
        active = true
        status = "Connecting…"
        generation = UUID()
        let id = generation
        receiveTask = Task { [weak self] in
            guard let self else { return }
            let allowed = await AVAudioApplication.requestRecordPermission()
            guard self.active, self.generation == id else { return }
            guard allowed else { self.stop("Microphone permission denied. Enable it in Settings."); return }
            do {
                try self.audio.prepareSession()
                self.log("Audio session active before setup; \(self.audio.route)")
            } catch {
                self.log("Audio session did not start before setup; it is tried again when setup is accepted")
            }
            let credential: String
            switch gatewayPlan {
            case .failed(let reason):
                self.stop(reason)
                return
            case .ready(let endpoint):
                do {
                    credential = try await endpoint.mintLiveToken(model: self.model)
                    guard self.active, self.generation == id else { return }
                    self.activeGateway = endpoint
                    self.log("Mac minted a short-lived voice credential")
                    await self.adoptRememberedOpenJobs(endpoint)
                    guard self.active, self.generation == id else { return }
                    await self.adoptListedOpenRequests(endpoint)
                    guard self.active, self.generation == id else { return }
                } catch {
                    self.stop(self.mintFailureCopy(error))
                    return
                }
            case .unused:
                guard pasted.hasPrefix("auth_tokens/") else {
                    self.stop("Couldn't start the voice session. Add the Mac gateway, or paste a session token from the Mac helper.")
                    return
                }
                credential = pasted
                self.log("Using a pasted session token; Mac mint was not configured")
            }
            self.connect(credential: credential, id: id)
        }
    }

    private func connect(credential: String, id: UUID) {
        status = "Connecting…"
        log(runtimeLabel)
        log("Session start model=\(model) iOS=\(UIDevice.current.systemVersion)")
        let url = URL(string: "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1alpha.GenerativeService.BidiGenerateContentConstrained")!
        var request = URLRequest(url: url)
        request.setValue("Token \(credential)", forHTTPHeaderField: "Authorization")
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = 20
        let session = URLSession(configuration: config)
        connection = session
        let ws = session.webSocketTask(with: request)
        socket = ws
        let outgoing = WebSocketSender(task: ws)
        sender = outgoing
        ws.maximumMessageSize = 2_000_000
        ws.resume()
        startupTimeout = Task { [weak self] in
            try? await Task.sleep(for: .seconds(20))
            guard !Task.isCancelled, let self, self.active, self.generation == id, !self.ready else { return }
            self.stop("Setup timed out. Check Live access and mint a fresh token.")
        }
        receiveTask = Task { [weak self] in
            guard let self else { return }
            do {
                try await outgoing.send(self.setupMessage())
                while !Task.isCancelled, self.active, self.generation == id {
                    let message = try await ws.receive()
                    guard self.active, self.generation == id else { break }
                    let data: Data
                    switch message {
                    case .data(let value): data = value
                    case .string(let value): data = Data(value.utf8)
                    @unknown default: continue
                    }
                    let object = try JSONSerialization.jsonObject(with: data) as? [String: Any] ?? [:]
                    try self.handle(object, id: id, ws: ws)
                }
            } catch AudioIO.AudioFailure.playbackOverflow {
                if self.active, self.generation == id {
                    self.stop("Playback queue exceeded 20 seconds; stopped locally (not a confirmed network failure).")
                }
            } catch AudioIO.AudioFailure.invalidFormat {
                if self.active, self.generation == id {
                    self.stop("Audio format/buffer invalid; stopped locally.")
                }
            } catch AudioIO.AudioFailure.engineNotRunning {
                if self.active, self.generation == id {
                    self.stop("Audio engine did not stay running. Check input/output device and restart; no microphone audio uploaded.")
                }
            } catch {
                if self.active, self.generation == id {
                    // Never log raw errors: URL/request descriptions may include credentials.
                    let failure = error as NSError
                    if failure.domain == NSURLErrorDomain {
                        self.stop("WebSocket receive failed: URL error code \(failure.code), close code \(ws.closeCode.rawValue).")
                    } else if failure.domain == NSCocoaErrorDomain, failure.code == 3840 {
                        self.stop("Server message JSON could not be decoded.")
                    } else {
                        self.stop("Session failed: unclassified local/network error; close code \(ws.closeCode.rawValue).")
                    }
                }
            }
        }
    }

    private func handle(_ object: [String: Any], id: UUID, ws: URLSessionWebSocketTask) throws {
        receivedMessages += 1
        for kind in object.keys.sorted() where loggedMessageKinds.insert(kind).inserted {
            log("Gemini sent its first \(kind) message")
        }
        if let toolCall = object["toolCall"] as? [String: Any] {
            acceptToolCall(toolCall)
        }
        if object["error"] != nil { stop("Gemini rejected session. Verify Live access/model/quota; no automatic retry."); return }
        if object["goAway"] != nil { stop("Server session expiring. Restart with a fresh token."); return }
        if object["setupComplete"] != nil, !ready, !startingAudio {
            startupTimeout?.cancel()
            startingAudio = true
            log("Gemini setup accepted; waiting for the audio route to settle")
            Task { [weak self] in
                guard let self else { return }
                await self.waitForQuietAudioRoute(id: id)
                guard self.active, self.generation == id else { return }
                self.startingAudio = false
                self.startAudio(id: id)
            }
        }
        try handleServerContent(object, id: id)
    }

    // AirPods keep renegotiating the headset link for a moment after the session
    // activates. A graph built in that window runs at a stale rate or fails to start.
    private func waitForQuietAudioRoute(id: UUID) async {
        let began = ProcessInfo.processInfo.systemUptime
        while active, generation == id {
            let now = ProcessInfo.processInfo.systemUptime
            let quiet = now - lastAudioNoticeAt >= 0.4
            if quiet && audio.inputMatchesHardware {
                log("Audio route quiet after \(Int((now - began) * 1000)) ms; \(audio.hardwareDescription)")
                return
            }
            if now - began >= 1.5 {
                log("Audio route still settling after 1.5 s; starting anyway. \(audio.hardwareDescription)")
                return
            }
            try? await Task.sleep(for: .milliseconds(100))
        }
    }

    private func startAudio(id: UUID) {
        let onDrop: @Sendable () -> Void = { [weak self] in
            Task { @MainActor in
                guard let self, self.active, self.generation == id else { return }
                self.stop("Microphone conversion or send backlog failed; session stopped.")
            }
        }
        let stream: AsyncStream<MicPacket>
        do {
            stream = try audio.start(onDrop: onDrop)
        } catch {
            log("Audio did not start (\(audioFailureKind(error))); trying once more on \(audio.route)")
            do {
                stream = try audio.migrateToCurrentRoute(onDrop: onDrop)
            } catch {
                stop("Audio could not start on \(audio.route) (\(audioFailureKind(error))). Tap Start again.")
                return
            }
        }
        ready = true
        settlingAudio = true
        route = audio.route
        status = "Starting audio — waiting for microphone"
        log("Setup accepted; \(route)")
        log(audio.formatDescription)
        log(audio.hardwareDescription)
        messagesAtAudioStart = receivedMessages
        sayPendingOpenResults()
        // AirPods HFP often stops the graph before the first diagnostic tick;
        // recover immediately so the first reply is not delayed ~2–5 s.
        if !recoverStartupGraphIfNeeded() { return }
        diagnosticsTask = Task { [weak self] in
            var lastStatusLog = ProcessInfo.processInfo.systemUptime
            var settleDeadline = lastStatusLog + 8
            while !Task.isCancelled {
                let settlePoll = self?.settlingAudio == true
                try? await Task.sleep(for: .milliseconds(settlePoll ? 250 : 2000))
                guard !Task.isCancelled, let self, self.active, self.generation == id else { return }
                let uptime = ProcessInfo.processInfo.systemUptime
                if self.settlingAudio, self.capturedPackets == 0, uptime >= settleDeadline {
                    if self.rebuildAudioPath("No microphone packets 8 s after startup", mismatch: nil) {
                        settleDeadline = uptime + 4
                        continue
                    }
                    self.stop("No microphone audio came from \(self.audio.route) after startup. Tap Start again.")
                    return
                }
                if !self.recoverStartupGraphIfNeeded() { return }
                self.checkAudioHealth("Periodic check")
                self.rebuildIfGeminiHearsNothing()
                let now = ProcessInfo.processInfo.systemUptime
                guard now - lastStatusLog >= 2 else { continue }
                lastStatusLog = now
                let db = Int(20 * log10(max(self.peakRMS, 0.000001)))
                self.log("Audio: captured=\(self.capturedPackets) packets uploaded=\(self.uploadedBytes) bytes peak=\(db)dBFS voiced=\(String(format: "%.1f", self.voicedSeconds))s received=\(self.receivedMessages) messages heard=\(self.heardCharacters) chars audio=\(self.receivedAudioBytes) bytes played=\(self.playedChunks) chunks queued=\(String(format: "%.2f", self.audio.bufferedSeconds))s")
                if self.capturedPackets == 0 { self.log("No converted microphone packets yet; check input device/permission and runtime") }
                self.peakRMS = 0
            }
        }
        beginMicUpload(stream: stream, id: id)
        deadline = Task { [weak self] in
            try? await Task.sleep(for: .seconds(480))
            guard !Task.isCancelled, let self, self.generation == id else { return }
            self.stop("Eight-minute prototype session limit. Mint a fresh token to restart.")
        }
    }

    private func handleServerContent(_ object: [String: Any], id: UUID) throws {
        guard let content = object["serverContent"] as? [String: Any] else { return }
        if content["interrupted"] as? Bool == true {
            audio.interrupt()
            awaitingFirstAudio = true
            log("Server barge-in: queued playback cleared")
        }
        if let turnData = content["modelTurn"] as? [String: Any],
           let parts = turnData["parts"] as? [[String: Any]] {
            for part in parts {
                guard let inline = part["inlineData"] as? [String: Any],
                      let mime = inline["mimeType"] as? String, mime.hasPrefix("audio/pcm"),
                      let encoded = inline["data"] as? String, let data = Data(base64Encoded: encoded) else { continue }
                receivedAudioBytes += data.count
                let first = awaitingFirstAudio
                awaitingFirstAudio = false
                let end = speechEnd ?? lastVoice
                if first { turn += 1 }
                let turnNumber = turn
                // First chunk after an initial graph restart must rebind playback;
                // engine/player flags alone miss stale edges after HFP settle.
                let forceRebuild = playedChunks == 0 && retriedInitialGraph
                let repaired = try audio.play(data, forceRebuild: forceRebuild) { [weak self] onset in
                    guard let self, self.active, self.generation == id else { return }
                    self.playedChunks += 1
                    guard first else { return }
                    if let end, onset >= end {
                        self.log("Turn \(turnNumber): local EOS → playback estimate \(Int((onset - end) * 1000)) ms")
                    } else { self.log("Turn \(turnNumber): no reliable local speech endpoint") }
                }
                if repaired {
                    log("Playback path rebuilt after route/config settle; player reconnected")
                }
            }
        }
        if let heard = (content["inputTranscription"] as? [String: Any])?["text"] as? String {
            heardText += heard
            heardCharacters += heard.count
        }
        if let said = (content["outputTranscription"] as? [String: Any])?["text"] as? String {
            saidText += said
        }
        if content["turnComplete"] as? Bool == true {
            awaitingFirstAudio = true
            speechEnd = nil
            lastVoice = nil
            flushTranscripts()
            log("Model turn complete")
        }
    }

    private func beginMicUpload(stream: AsyncStream<MicPacket>, id: UUID) {
        sendTask?.cancel()
        sendTask = Task { [weak self] in
            guard let self else { return }
            do {
                for await packet in stream {
                    guard !Task.isCancelled, self.active, self.generation == id else { break }
                    self.capturedPackets += 1
                    self.peakRMS = max(self.peakRMS, packet.rms)
                    if packet.voiced {
                        self.voicedSeconds += Double(packet.data.count) / 32_000
                        self.lastVoice = packet.capturedAt
                        self.speechEnd = nil
                    } else if let last = self.lastVoice, packet.capturedAt - last > 0.3 {
                        self.speechEnd = last
                    }
                    try await self.sender?.send(["realtimeInput": ["audio": ["mimeType": "audio/pcm;rate=16000",
                                                                              "data": packet.data.base64EncodedString()]]])
                    self.uploadedBytes += packet.data.count
                    if self.capturedPackets == 1 {
                        self.settlingAudio = false
                        self.publishListeningStatus()
                        self.log("First microphone packet uploaded")
                    }
                }
            } catch {
                if self.active, self.generation == id { self.stop("Audio upload failed") }
            }
        }
    }

    // Keep the Live socket. Rebuild local capture and playback when AirPods
    // disconnect or the speaker changes after startup.
    private func recoverMidSessionRouteChange(id: UUID, reason: String? = nil) {
        guard active, ready, generation == id, !recoveringRoute else { return }
        healthCheck?.cancel(); healthCheck = nil
        recoveringRoute = true
        log("\(reason ?? "Route changed mid-session"): \(audio.route) — rebuilding capture/playback")
        status = "Listening — recovering audio route"
        do {
            let stream = try audio.migrateToCurrentRoute { [weak self] in
                Task { @MainActor in
                    guard let self, self.active, self.generation == id else { return }
                    self.stop("Microphone conversion or send backlog failed after route change.")
                }
            }
            route = audio.route
            retriedInitialGraph = true
            awaitingFirstAudio = true
            recoveringRoute = false
            log("Audio path recovered after route change; \(route)")
            log(audio.formatDescription)
            log(audio.hardwareDescription)
            publishListeningStatus()
            beginMicUpload(stream: stream, id: id)
        } catch {
            recoveringRoute = false
            let kind = audioFailureKind(error)
            // Mid-switch, the headset link can refuse a start that works half a second later.
            guard audioRebuilds < Self.audioRebuildLimit else {
                stop("Audio could not come back on \(audio.route) (\(kind)). Tap Start again.")
                return
            }
            log("Audio rebuild failed (\(kind)); trying again in 0.5 s")
            rebuildRetry?.cancel()
            rebuildRetry = Task { [weak self] in
                try? await Task.sleep(for: .milliseconds(500))
                guard !Task.isCancelled, let self, self.generation == id else { return }
                self.rebuildRetry = nil
                self.rebuildAudioPath("Retrying audio rebuild", mismatch: nil)
            }
        }
    }

    /// Safe for logs: an error case name or an OSStatus, never a description.
    private func audioFailureKind(_ error: Error) -> String {
        if let failure = error as? AudioIO.AudioFailure { return "\(failure)" }
        let failure = error as NSError
        return "\(failure.domain) \(failure.code)"
    }

    // Notifications arrive in bursts while HFP settles; check once the burst is over.
    private func scheduleAudioHealthCheck(_ reason: String) {
        guard active, ready, !recoveringRoute else { return }
        let id = generation
        healthCheck?.cancel()
        healthCheck = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(300))
            guard !Task.isCancelled, let self, self.generation == id else { return }
            self.healthCheck = nil
            self.checkAudioHealth(reason)
        }
    }

    private func checkAudioHealth(_ reason: String) {
        guard active, ready, !recoveringRoute, rebuildRetry == nil,
              let mismatch = audio.captureMismatch else { return }
        if mismatch == acceptedMismatch { return }
        if mismatch == lastRebuildMismatch {
            // A rebuild already ran for this and the hardware still reports it, so it is how this route runs.
            acceptedMismatch = mismatch
            log("\(reason): \(mismatch) is still there after a rebuild; leaving the audio path as it is")
            return
        }
        if !rebuildAudioPath("\(reason): \(mismatch)", mismatch: mismatch) { acceptedMismatch = mismatch }
    }

    // Speech that Gemini never transcribes means it is not getting usable audio.
    private func rebuildIfGeminiHearsNothing() {
        guard !rebuiltForSilentServer, !recoveringRoute, rebuildRetry == nil, voicedSeconds >= 4,
              heardCharacters == 0, receivedAudioBytes == 0 else { return }
        rebuiltForSilentServer = true
        rebuildAudioPath("Gemini sent nothing back after \(Int(voicedSeconds)) s of speech", mismatch: nil)
    }

    @discardableResult
    private func rebuildAudioPath(_ reason: String, mismatch: String?) -> Bool {
        guard audioRebuilds < Self.audioRebuildLimit else {
            log("\(reason); audio was already rebuilt \(audioRebuilds) times this session, so it is left as it is")
            return false
        }
        audioRebuilds += 1
        lastRebuildMismatch = mismatch
        recoverMidSessionRouteChange(id: generation, reason: reason)
        return true
    }

    private func flushTranscripts() {
        let heard = heardText.trimmingCharacters(in: .whitespacesAndNewlines)
        let said = saidText.trimmingCharacters(in: .whitespacesAndNewlines)
        if !heard.isEmpty { log("Heard: \(heard)") }
        if !said.isEmpty { log("Said: \(said)") }
        heardText = ""
        saidText = ""
    }

    // Returns false when recovery failed and the session was stopped.
    private func recoverStartupGraphIfNeeded() -> Bool {
        guard active, !audio.isRunning, !recoveringRoute, rebuildRetry == nil else { return true }
        if capturedPackets == 0, receivedAudioBytes == 0 {
            do {
                try audio.restartInitialGraph(allowRouteLabelChange: true)
                retriedInitialGraph = true
                route = audio.route
                log("Initial audio graph restarted; capture format unchanged")
                return true
            } catch {
                log("Initial audio graph could not restart with the same format; rebuilding it")
            }
        }
        if rebuildAudioPath("Audio engine stopped after setup", mismatch: nil) { return active }
        stop("The audio engine stopped on \(audio.route) and could not be rebuilt. Tap Start again.")
        return false
    }

    func stop(_ reason: String) {
        generation = UUID()
        ready = false
        active = false
        receiveTask?.cancel(); receiveTask = nil
        sendTask?.cancel(); sendTask = nil
        deadline?.cancel(); deadline = nil
        diagnosticsTask?.cancel(); diagnosticsTask = nil
        healthCheck?.cancel(); healthCheck = nil
        rebuildRetry?.cancel(); rebuildRetry = nil
        startingAudio = false
        startupTimeout?.cancel(); startupTimeout = nil
        sender = nil
        activeGateway = nil
        socket?.cancel(with: .normalClosure, reason: nil); socket = nil
        connection?.invalidateAndCancel(); connection = nil
        audio.stop()
        speechEnd = nil; lastVoice = nil; awaitingFirstAudio = true; turn = 0
        retriedInitialGraph = false
        recoveringRoute = false
        settlingAudio = false
        capturedPackets = 0; uploadedBytes = 0; receivedMessages = 0
        receivedAudioBytes = 0; playedChunks = 0; peakRMS = 0
        audioRebuilds = 0; lastRebuildMismatch = nil; acceptedMismatch = nil
        messagesAtAudioStart = 0; voicedSeconds = 0; rebuiltForSilentServer = false
        heardCharacters = 0; loggedMessageKinds.removeAll()
        macToolInFlight = 0
        openProgressShown.removeAll()
        openProgressSpoken.removeAll()
        resetOpenJobs()
        status = reason
        log(reason)
    }

    private enum GatewayPreparation {
        case unused
        case ready(GatewayEndpoint)
        case failed(String)
    }

    private func prepareGateway() -> GatewayPreparation {
        let url = gatewayURL.trimmingCharacters(in: .whitespacesAndNewlines)
        let bearer = gatewayToken.trimmingCharacters(in: .whitespacesAndNewlines)
        if url.isEmpty && bearer.isEmpty { return .unused }
        if url.isEmpty || bearer.isEmpty {
            return .failed("Couldn't start the voice session. The Mac gateway needs both its URL and bearer.")
        }
        guard let endpoint = GatewayEndpoint(urlString: url, bearer: bearer) else {
            return .failed("Couldn't start the voice session. The gateway URL needs to be an http or https address, and the bearer must be at least 16 characters.")
        }
        return .ready(endpoint)
    }

    private func mintFailureCopy(_ error: Error) -> String {
        guard let gatewayError = error as? GatewayError else {
            return "Couldn't start the voice session. The Mac could not mint a voice credential."
        }
        switch gatewayError {
        case .unauthorized:
            return "Couldn't start the voice session. The gateway bearer was rejected."
        case .geminiKeyMissing:
            return "Couldn't start the voice session. Set the Gemini key on the Mac and leave the gateway running."
        case .unreachable:
            return "I can't reach your Mac right now."
        case .mintRejected, .invalidResponse, .commandRejected:
            return "Couldn't start the voice session. The Mac could not mint a voice credential."
        }
    }

    private func setupMessage() -> [String: Any] {
        [
            "setup": [
                "model": "models/\(model)",
                "generationConfig": ["responseModalities": ["AUDIO"]],
                "inputAudioTranscription": [String: Any](),
                "outputAudioTranscription": [String: Any](),
                "systemInstruction": [
                    "parts": [[
                        "text": VoiceSession.systemInstructions,
                    ]],
                ],
                "tools": [[
                    "functionDeclarations": [
                        [
                            "name": MacPing.functionName,
                            "description": "Ping the Mac gateway. Returns the real job status, result, and executionCount. executionCount 1 means this request ran once.",
                            "parameters": [
                                "type": "OBJECT",
                                "properties": [String: String](),
                            ],
                        ],
                        [
                            "name": CurrentWeather.functionName,
                            "description": "Get the current weather for one place from the Mac. Returns the real job status and, when completed, location, temperatureC, temperatureF, condition, windKmph, and humidity.",
                            "parameters": [
                                "type": "OBJECT",
                                "properties": [
                                    "location": [
                                        "type": "STRING",
                                        "description": "The city or place the user named.",
                                    ],
                                ],
                                "required": ["location"],
                            ],
                        ],
                        [
                            "name": SendIMessage.functionName,
                            "description": "Send one iMessage after Tim has heard who you will text and said yes. You write the message. Call it once. accepted means Messages took the request. It does not mean the other person received it.",
                            "parameters": [
                                "type": "OBJECT",
                                "properties": [
                                    "recipient": [
                                        "type": "STRING",
                                        "description": "The contact name Tim confirmed. Use the name he said.",
                                    ],
                                    "text": [
                                        "type": "STRING",
                                        "description": "The natural message you wrote after he said yes. Do not read this aloud.",
                                    ],
                                ],
                                "required": ["recipient", "text"],
                            ],
                        ],
                        [
                            "name": CreateCalendarEvent.functionName,
                            "description": "Create one calendar event after the user has heard the title, the start, and the end and said yes. Call it once. created means Calendar made that event.",
                            "parameters": [
                                "type": "OBJECT",
                                "properties": [
                                    "title": [
                                        "type": "STRING",
                                        "description": "The event title the user confirmed.",
                                    ],
                                    "start": [
                                        "type": "STRING",
                                        "description": "The confirmed start as an ISO-8601 datetime, such as 2026-11-29T16:00.",
                                    ],
                                    "end": [
                                        "type": "STRING",
                                        "description": "The confirmed end as an ISO-8601 datetime.",
                                    ],
                                ],
                                "required": ["title", "start", "end"],
                            ],
                        ],
                        [
                            "name": CreateNote.functionName,
                            "description": "Create one note after the user has heard the title and the text and said yes to that same note. Call it once. created means Notes made that note.",
                            "parameters": [
                                "type": "OBJECT",
                                "properties": [
                                    "title": [
                                        "type": "STRING",
                                        "description": "The note title the user confirmed.",
                                    ],
                                    "text": [
                                        "type": "STRING",
                                        "description": "The note text the user confirmed.",
                                    ],
                                ],
                                "required": ["title", "text"],
                            ],
                        ],
                        [
                            "name": CreateReminder.functionName,
                            "description": "Create one reminder after the user has heard the title, and the time when one was given, and said yes. Call it once. Do not pass a time the user did not give. created means Reminders made that reminder.",
                            "parameters": [
                                "type": "OBJECT",
                                "properties": [
                                    "title": [
                                        "type": "STRING",
                                        "description": "The reminder title the user confirmed.",
                                    ],
                                    "when": [
                                        "type": "STRING",
                                        "description": "The time the user gave, as an ISO-8601 datetime. Omit this when the user did not give a time.",
                                    ],
                                ],
                                "required": ["title"],
                            ],
                        ],
                        [
                            "name": SendMail.functionName,
                            "description": "Send one email after the user has heard who it is for, the subject, and the text and said yes to that same email. Call it once. A named person is looked up like an iMessage. accepted means Mail took the request. It does not mean the message was received.",
                            "parameters": [
                                "type": "OBJECT",
                                "properties": [
                                    "recipient": [
                                        "type": "STRING",
                                        "description": "The person or address the user confirmed.",
                                    ],
                                    "subject": [
                                        "type": "STRING",
                                        "description": "The subject the user confirmed.",
                                    ],
                                    "text": [
                                        "type": "STRING",
                                        "description": "The email text the user confirmed.",
                                    ],
                                ],
                                "required": ["recipient", "subject", "text"],
                            ],
                        ],
                        [
                            "name": OpenRequest.functionName,
                            "description": "Hand one task to the Mac after the user has heard it said back and said yes. It runs in the background: say it has started and keep talking. A new request starts its own job even if another one is still running. The first one keeps running. Updates with status running carry the Mac's progress line and are not a result. Say a local file path only when the result includes previewPath.",
                            "behavior": "NON_BLOCKING",
                            "parameters": [
                                "type": "OBJECT",
                                "properties": [
                                    "request": [
                                        "type": "STRING",
                                        "description": "The full task the user confirmed, in the user's words, with every detail they gave.",
                                    ],
                                ],
                                "required": ["request"],
                            ],
                        ],
                        [
                            "name": OpenStop.functionName,
                            "description": "Stop the open request that is already running. Call it once when the user says stop. Do not use it for weather, a message, a calendar event, a note, a reminder, or an email. Nothing is sent. If nothing is running, the result says so. The microphone stays open.",
                            "parameters": [
                                "type": "OBJECT",
                                "properties": [String: String](),
                            ],
                        ],
                        [
                            "name": OpenList.functionName,
                            "description": "List every open request still queued, running, or stopping on the Mac, including ones from earlier in the day. Each summary is a short status, not a result. Say every summary. Do not add a file path.",
                            "parameters": [
                                "type": "OBJECT",
                                "properties": [String: String](),
                            ],
                        ],
                    ],
                ]],
            ],
        ]
    }

    private func publishListeningStatus() {
        guard active, capturedPackets > 0 else { return }
        status = macToolInFlight > 0 ? "Listening — Working on that." : "Listening."
    }

    private func acceptToolCall(_ toolCall: [String: Any]) {
        guard let calls = toolCall["functionCalls"] as? [[String: Any]] else { return }
        for call in calls {
            guard let name = call["name"] as? String else { continue }
            guard let callID = call["id"] as? String, !callID.isEmpty else {
                log("Tool call had no id; it was not sent to the Mac")
                continue
            }
            if name == MacPing.functionName {
                dispatchMacPing(callID: callID)
            } else if name == CurrentWeather.functionName {
                dispatchWeather(callID: callID, args: call["args"] as? [String: Any] ?? [:])
            } else if name == SendIMessage.functionName {
                dispatchSend(callID: callID, args: call["args"] as? [String: Any] ?? [:])
            } else if name == CreateCalendarEvent.functionName {
                dispatchCalendar(callID: callID, args: call["args"] as? [String: Any] ?? [:])
            } else if name == CreateNote.functionName {
                dispatchNote(callID: callID, args: call["args"] as? [String: Any] ?? [:])
            } else if name == CreateReminder.functionName {
                dispatchReminder(callID: callID, args: call["args"] as? [String: Any] ?? [:])
            } else if name == SendMail.functionName {
                dispatchMail(callID: callID, args: call["args"] as? [String: Any] ?? [:])
            } else if name == OpenRequest.functionName {
                dispatchOpen(callID: callID, args: call["args"] as? [String: Any] ?? [:])
            } else if name == OpenStop.functionName {
                dispatchStop(callID: callID)
            } else if name == OpenList.functionName {
                dispatchList(callID: callID)
            } else {
                dispatchRejectedTool(callID: callID, name: name)
            }
        }
    }

    private func dispatchMacPing(callID: String) {
        guard handledToolCalls.insert(callID).inserted else { return }
        let generationAtCall = generation
        let gateway = activeGateway
        let requestKey = MacPing.requestKey(callID: callID)
        macToolInFlight += 1
        jobLine = "Working on that."
        publishListeningStatus()
        log("Mac ping accepted; voice stays live")
        Task { [weak self] in
            guard let self else { return }
            let outcome = await self.performMacPing(gateway: gateway, requestKey: requestKey)
            guard self.generation == generationAtCall else { return }
            self.macToolInFlight = max(0, self.macToolInFlight - 1)
            self.jobLine = outcome.line
            self.publishListeningStatus()
            self.log(outcome.logLine)
            guard self.active, let sender = self.sender else { return }
            do {
                try await sender.send([
                    "toolResponse": [
                        "functionResponses": [[
                            "id": callID,
                            "name": MacPing.functionName,
                            "response": outcome.response,
                        ]],
                    ],
                ])
            } catch {
                self.log("Mac ping result stayed on screen; it could not be sent back to the voice session")
            }
        }
    }

    private func dispatchWeather(callID: String, args: [String: Any]) {
        guard handledToolCalls.insert(callID).inserted else { return }
        let generationAtCall = generation
        let location = (args["location"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        if location.isEmpty {
            log("Weather request had no place; it was not sent to the Mac")
            let response: [String: Any] = [
                "status": "refused",
                "error": "Ask which city. No weather was looked up.",
            ]
            Task { [weak self] in
                guard let self, self.generation == generationAtCall, self.active, let sender = self.sender else { return }
                try? await sender.send([
                    "toolResponse": [
                        "functionResponses": [[
                            "id": callID,
                            "name": CurrentWeather.functionName,
                            "response": response,
                        ]],
                    ],
                ])
            }
            return
        }
        let gateway = activeGateway
        let requestKey = CurrentWeather.requestKey(callID: callID)
        macToolInFlight += 1
        jobLine = "Working on that."
        publishListeningStatus()
        log("Weather request accepted; voice stays live")
        Task { [weak self] in
            guard let self else { return }
            let outcome = await self.performWeather(gateway: gateway, requestKey: requestKey, location: location)
            guard self.generation == generationAtCall else { return }
            self.macToolInFlight = max(0, self.macToolInFlight - 1)
            self.jobLine = outcome.line
            self.publishListeningStatus()
            self.log(outcome.logLine)
            guard self.active, let sender = self.sender else { return }
            do {
                try await sender.send([
                    "toolResponse": [
                        "functionResponses": [[
                            "id": callID,
                            "name": CurrentWeather.functionName,
                            "response": outcome.response,
                        ]],
                    ],
                ])
            } catch {
                self.log("Weather result stayed on screen; it could not be sent back to the voice session")
            }
        }
    }

    private func dispatchSend(callID: String, args: [String: Any]) {
        guard handledToolCalls.insert(callID).inserted else { return }
        let generationAtCall = generation
        let recipient = (args["recipient"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let text = args["text"] as? String ?? ""
        if recipient.isEmpty || text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            log("iMessage send was missing a recipient or text; it was not sent to the Mac")
            let response: [String: Any] = [
                "status": "refused",
                "accepted": false,
                "receivedByOtherPerson": false,
                "error": "Say who the message is for, write it after he says yes, and send nothing until then.",
            ]
            Task { [weak self] in
                guard let self, self.generation == generationAtCall, self.active, let sender = self.sender else { return }
                try? await sender.send([
                    "toolResponse": [
                        "functionResponses": [[
                            "id": callID,
                            "name": SendIMessage.functionName,
                            "response": response,
                        ]],
                    ],
                ])
            }
            return
        }
        let gateway = activeGateway
        let requestKey = SendIMessage.requestKey(callID: callID)
        macToolInFlight += 1
        jobLine = "Working on that."
        publishListeningStatus()
        log("iMessage send accepted; voice stays live")
        Task { [weak self] in
            guard let self else { return }
            let outcome = await self.performSend(gateway: gateway, requestKey: requestKey, recipient: recipient, text: text)
            guard self.generation == generationAtCall else { return }
            self.macToolInFlight = max(0, self.macToolInFlight - 1)
            self.jobLine = outcome.line
            self.publishListeningStatus()
            self.log(outcome.logLine)
            guard self.active, let sender = self.sender else { return }
            do {
                try await sender.send([
                    "toolResponse": [
                        "functionResponses": [[
                            "id": callID,
                            "name": SendIMessage.functionName,
                            "response": outcome.response,
                        ]],
                    ],
                ])
            } catch {
                self.log("iMessage result stayed on screen; it could not be sent back to the voice session")
            }
        }
    }

    private func dispatchCalendar(callID: String, args: [String: Any]) {
        guard handledToolCalls.insert(callID).inserted else { return }
        let generationAtCall = generation
        let title = (args["title"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let start = (args["start"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let end = (args["end"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        if title.isEmpty || start.isEmpty || end.isEmpty {
            log("Calendar event was missing a title or a time; it was not sent to the Mac")
            let response: [String: Any] = [
                "status": "refused",
                "created": false,
                "error": "Ask for the missing title, start, or end, repeat all three, and wait for yes. Nothing was created.",
            ]
            Task { [weak self] in
                guard let self, self.generation == generationAtCall, self.active, let sender = self.sender else { return }
                try? await sender.send([
                    "toolResponse": [
                        "functionResponses": [[
                            "id": callID,
                            "name": CreateCalendarEvent.functionName,
                            "response": response,
                        ]],
                    ],
                ])
            }
            return
        }
        let gateway = activeGateway
        let requestKey = CreateCalendarEvent.requestKey(callID: callID)
        macToolInFlight += 1
        jobLine = "Working on that."
        publishListeningStatus()
        log("Calendar event accepted; voice stays live")
        Task { [weak self] in
            guard let self else { return }
            let outcome = await self.performCreate(
                gateway: gateway,
                requestKey: requestKey,
                title: title,
                start: start,
                end: end
            )
            guard self.generation == generationAtCall else { return }
            self.macToolInFlight = max(0, self.macToolInFlight - 1)
            self.jobLine = outcome.line
            self.publishListeningStatus()
            self.log(outcome.logLine)
            guard self.active, let sender = self.sender else { return }
            do {
                try await sender.send([
                    "toolResponse": [
                        "functionResponses": [[
                            "id": callID,
                            "name": CreateCalendarEvent.functionName,
                            "response": outcome.response,
                        ]],
                    ],
                ])
            } catch {
                self.log("Calendar result stayed on screen; it could not be sent back to the voice session")
            }
        }
    }

    private func dispatchNote(callID: String, args: [String: Any]) {
        guard handledToolCalls.insert(callID).inserted else { return }
        let generationAtCall = generation
        let title = (args["title"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let text = args["text"] as? String ?? ""
        if title.isEmpty || text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            log("Note was missing a title or text; it was not sent to the Mac")
            let response: [String: Any] = [
                "status": "refused",
                "created": false,
                "error": "Ask for the missing title or text, repeat both, and wait for yes. Nothing was created.",
            ]
            Task { [weak self] in
                guard let self, self.generation == generationAtCall, self.active, let sender = self.sender else { return }
                try? await sender.send([
                    "toolResponse": [
                        "functionResponses": [[
                            "id": callID,
                            "name": CreateNote.functionName,
                            "response": response,
                        ]],
                    ],
                ])
            }
            return
        }
        let gateway = activeGateway
        let requestKey = CreateNote.requestKey(callID: callID)
        macToolInFlight += 1
        jobLine = "Working on that."
        publishListeningStatus()
        log("Note accepted; voice stays live")
        Task { [weak self] in
            guard let self else { return }
            let outcome = await self.performNote(gateway: gateway, requestKey: requestKey, title: title, text: text)
            guard self.generation == generationAtCall else { return }
            self.macToolInFlight = max(0, self.macToolInFlight - 1)
            self.jobLine = outcome.line
            self.publishListeningStatus()
            self.log(outcome.logLine)
            guard self.active, let sender = self.sender else { return }
            do {
                try await sender.send([
                    "toolResponse": [
                        "functionResponses": [[
                            "id": callID,
                            "name": CreateNote.functionName,
                            "response": outcome.response,
                        ]],
                    ],
                ])
            } catch {
                self.log("Note result stayed on screen; it could not be sent back to the voice session")
            }
        }
    }

    private func dispatchReminder(callID: String, args: [String: Any]) {
        guard handledToolCalls.insert(callID).inserted else { return }
        let generationAtCall = generation
        let title = (args["title"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let when = (args["when"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        if title.isEmpty {
            log("Reminder was missing a title; it was not sent to the Mac")
            let response: [String: Any] = [
                "status": "refused",
                "created": false,
                "error": "Ask for the title, repeat it, and wait for yes. Nothing was created.",
            ]
            Task { [weak self] in
                guard let self, self.generation == generationAtCall, self.active, let sender = self.sender else { return }
                try? await sender.send([
                    "toolResponse": [
                        "functionResponses": [[
                            "id": callID,
                            "name": CreateReminder.functionName,
                            "response": response,
                        ]],
                    ],
                ])
            }
            return
        }
        let gateway = activeGateway
        let requestKey = CreateReminder.requestKey(callID: callID)
        macToolInFlight += 1
        jobLine = "Working on that."
        publishListeningStatus()
        log("Reminder accepted; voice stays live")
        Task { [weak self] in
            guard let self else { return }
            let outcome = await self.performReminder(gateway: gateway, requestKey: requestKey, title: title, when: when)
            guard self.generation == generationAtCall else { return }
            self.macToolInFlight = max(0, self.macToolInFlight - 1)
            self.jobLine = outcome.line
            self.publishListeningStatus()
            self.log(outcome.logLine)
            guard self.active, let sender = self.sender else { return }
            do {
                try await sender.send([
                    "toolResponse": [
                        "functionResponses": [[
                            "id": callID,
                            "name": CreateReminder.functionName,
                            "response": outcome.response,
                        ]],
                    ],
                ])
            } catch {
                self.log("Reminder result stayed on screen; it could not be sent back to the voice session")
            }
        }
    }

    private func dispatchMail(callID: String, args: [String: Any]) {
        guard handledToolCalls.insert(callID).inserted else { return }
        let generationAtCall = generation
        let recipient = (args["recipient"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let subject = (args["subject"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let text = args["text"] as? String ?? ""
        if recipient.isEmpty || subject.isEmpty || text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            log("Mail was missing a recipient, subject, or text; it was not sent to the Mac")
            let response: [String: Any] = [
                "status": "refused",
                "accepted": false,
                "received": false,
                "error": "Ask for who it is for, the subject, and the text, repeat them, and wait for yes. Nothing was sent.",
            ]
            Task { [weak self] in
                guard let self, self.generation == generationAtCall, self.active, let sender = self.sender else { return }
                try? await sender.send([
                    "toolResponse": [
                        "functionResponses": [[
                            "id": callID,
                            "name": SendMail.functionName,
                            "response": response,
                        ]],
                    ],
                ])
            }
            return
        }
        let gateway = activeGateway
        let requestKey = SendMail.requestKey(callID: callID)
        macToolInFlight += 1
        jobLine = "Working on that."
        publishListeningStatus()
        log("Mail accepted; voice stays live")
        Task { [weak self] in
            guard let self else { return }
            let outcome = await self.performMail(
                gateway: gateway,
                requestKey: requestKey,
                recipient: recipient,
                subject: subject,
                text: text
            )
            guard self.generation == generationAtCall else { return }
            self.macToolInFlight = max(0, self.macToolInFlight - 1)
            self.jobLine = outcome.line
            self.publishListeningStatus()
            self.log(outcome.logLine)
            guard self.active, let sender = self.sender else { return }
            do {
                try await sender.send([
                    "toolResponse": [
                        "functionResponses": [[
                            "id": callID,
                            "name": SendMail.functionName,
                            "response": outcome.response,
                        ]],
                    ],
                ])
            } catch {
                self.log("Mail result stayed on screen; it could not be sent back to the voice session")
            }
        }
    }

    /// A spoken open_request with new words starts its own job. A job that is already running keeps running.
    private func dispatchOpen(callID: String, args: [String: Any]) {
        guard handledToolCalls.insert(callID).inserted else { return }
        let generationAtCall = generation
        let request = (args["request"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let gateway = activeGateway
        if request.isEmpty {
            refuseEmptyOpen(callID: callID, generationAtCall: generationAtCall)
            return
        }
        beginOpen(callID: callID, request: request, gateway: gateway, generationAtCall: generationAtCall)
    }

    private func refuseEmptyOpen(callID: String, generationAtCall: UUID) {
        log("Open request had no words; it was not sent to the Mac")
        let response: [String: Any] = [
            "status": "refused",
            "error": "Repeat what the user asked. Nothing was started.",
        ]
        Task { [weak self] in
            guard let self, self.generation == generationAtCall, self.active, let sender = self.sender else { return }
            try? await sender.send([
                "toolResponse": [
                    "functionResponses": [[
                        "id": callID,
                        "name": OpenRequest.functionName,
                        "response": response,
                    ]],
                ],
            ])
        }
    }

    /// Starts one job for these words. Jobs that are already running stay remembered and keep running.
    private func beginOpen(callID: String, request: String, gateway: GatewayEndpoint?, generationAtCall: UUID) {
        let requestKey = OpenRequest.requestKey(callID: callID)
        macToolInFlight += 1
        pendingOpenCalls.insert(callID)
        jobLine = "Working on that."
        openProgressSpoken[callID] = (nil, ProcessInfo.processInfo.systemUptime)
        publishListeningStatus()
        log("Open request accepted; voice stays live")
        Task { [weak self] in
            guard let self else { return }
            let outcome = await self.performOpen(gateway: gateway, requestKey: requestKey, text: request, onAccepted: { [weak self] job in
                guard let self, self.generation == generationAtCall else { return }
                self.noteOpenAccepted(job, callID: callID)
            }) { [weak self] progress in
                await self?.reportOpenProgress(progress, callID: callID, generationAtCall: generationAtCall)
            }
            guard self.generation == generationAtCall else { return }
            self.pendingOpenCalls.remove(callID)
            self.macToolInFlight = max(0, self.macToolInFlight - 1)
            switch outcome {
            case .finished(let job):
                self.sayOpenResult(job)
            case .running(let job):
                self.log("Open request still running after the first wait status=\(job.status) executionCount=\(job.executionCount); the same id is read again")
                if let gateway { self.watchRememberedOpenJob(gateway: gateway, id: job.id) }
            case .notStarted(let line, let logLine, let response):
                if let gateway, let id = self.openCallIDs.first(where: { $0.value == callID })?.key {
                    self.log("Open request lost the Mac after it started; the same id is read again")
                    self.watchRememberedOpenJob(gateway: gateway, id: id)
                } else {
                    self.openProgressSpoken[callID] = nil
                    self.jobLine = line
                    self.log(logLine)
                    self.sendOpenResponse(callID: callID, response: response)
                }
            }
            self.publishListeningStatus()
        }
    }

    private func sendOpenResponse(callID: String, response: [String: Any]) {
        guard active, let sender else { return }
        Task { [weak self] in
            do {
                try await sender.send([
                    "toolResponse": [
                        "functionResponses": [[
                            "id": callID,
                            "name": OpenRequest.functionName,
                            "response": response,
                            "willContinue": false,
                            "scheduling": "INTERRUPT",
                        ]],
                    ],
                ])
            } catch {
                self?.log("Open request result stayed on screen; it could not be sent back to the voice session")
            }
        }
    }

    /// Adds the new job to the list. The jobs already there stay.
    private func noteOpenAccepted(_ job: GatewayJob, callID: String) {
        pendingOpenCalls.remove(callID)
        guard !job.isTerminal else { return }
        guard job.command == nil || job.command == OpenRequest.command else { return }
        openCallIDs[job.id] = callID
        if !runningOpenJobIDs.contains(job.id) { runningOpenJobIDs.append(job.id) }
        OpenJobStore.add(job.id)
    }

    private func resetOpenJobs() {
        for watch in openWatches.values { watch.cancel() }
        openWatches.removeAll()
        runningOpenJobIDs.removeAll()
        openCallIDs.removeAll()
        pendingOpenCalls.removeAll()
        stoppedOpenJobIDs.removeAll()
        saidOpenJobIDs.removeAll()
        sayingOpenJobIDs.removeAll()
        pendingOpenResults.removeAll()
    }

    /// The newest running job that has not been asked to stop.
    private func newestUnstoppedOpenJob() -> String? {
        runningOpenJobIDs.last { !stoppedOpenJobIDs.contains($0) }
    }

    /// One spoken stop. Calls the open-request cancel once for the newest running job, then leaves the
    /// microphone capturing. The other jobs keep running, and each job's own watch says how it ended.
    private func dispatchStop(callID: String) {
        guard handledToolCalls.insert(callID).inserted else { return }
        let generationAtCall = generation
        let gateway = activeGateway
        let jobID = newestUnstoppedOpenJob()
        let waitForID = jobID == nil && !pendingOpenCalls.isEmpty
        if let jobID { stoppedOpenJobIDs.insert(jobID) }
        log(jobID == nil && !waitForID
            ? "Spoken stop with nothing running; microphone stays open"
            : "Spoken stop accepted once; microphone stays open")
        Task { [weak self] in
            guard let self else { return }
            var resolvedID = jobID
            if waitForID {
                for _ in 0..<50 {
                    if self.newestUnstoppedOpenJob() != nil || self.pendingOpenCalls.isEmpty { break }
                    try? await Task.sleep(for: .milliseconds(20))
                }
                resolvedID = self.newestUnstoppedOpenJob()
                if let resolvedID { self.stoppedOpenJobIDs.insert(resolvedID) }
            }
            let outcome = await self.performStop(gateway: gateway, jobID: resolvedID)
            guard self.generation == generationAtCall else { return }
            if outcome.restore, let resolvedID {
                self.stoppedOpenJobIDs.remove(resolvedID)
            }
            if outcome.announce {
                self.jobLine = outcome.line
            } else if self.jobLine == "Working on that." || self.jobLine.hasPrefix("Still running:") {
                self.jobLine = outcome.line
            }
            self.publishListeningStatus()
            self.log(outcome.logLine)
            guard self.active, let sender = self.sender else { return }
            do {
                try await sender.send([
                    "toolResponse": [
                        "functionResponses": [[
                            "id": callID,
                            "name": OpenStop.functionName,
                            "response": outcome.response,
                        ]],
                    ],
                ])
            } catch {
                self.log("Spoken stop stayed on screen; it could not be sent back to the voice session")
            }
        }
    }

    private func performStop(
        gateway: GatewayEndpoint?,
        jobID: String?
    ) async -> (line: String, logLine: String, response: [String: Any], announce: Bool, restore: Bool) {
        guard let jobID else {
            return (
                OpenStop.idleLine,
                "Spoken stop with no open request",
                ["status": "idle", "summary": OpenStop.idleLine],
                false,
                false
            )
        }
        guard let gateway else {
            let line = "I can't reach your Mac right now."
            return (
                line,
                "Spoken stop skipped; gateway was not configured",
                ["status": "unavailable", "error": line],
                false,
                true
            )
        }
        do {
            let job = try await gateway.stopOpen(id: jobID)
            if job.status == "cancelled" || job.status == "cancelling" {
                return (
                    OpenStop.stoppedLine,
                    "Spoken stop status=\(job.status) executionCount=\(job.executionCount)",
                    ["status": "cancelled", "summary": OpenStop.stoppedLine],
                    true,
                    false
                )
            }
            return (
                OpenStop.idleLine,
                "Spoken stop left the existing result alone status=\(job.status)",
                ["status": "idle", "summary": OpenStop.idleLine],
                false,
                false
            )
        } catch {
            let line = "I can't reach your Mac right now."
            return (
                line,
                "Spoken stop failed before the job changed",
                ["status": "failed", "error": line],
                false,
                true
            )
        }
    }

    /// Shows every new worker line at once. Speaks at most one line per interval, never the same line twice,
    /// and nothing before the first worker line, so the started line stands until the Mac says more.
    private func reportOpenProgress(_ progress: GatewayProgress, callID: String, generationAtCall: UUID) async {
        if let id = openCallIDs.first(where: { $0.value == callID })?.key, stoppedOpenJobIDs.contains(id) { return }
        guard generation == generationAtCall, active, let spoken = openProgressSpoken[callID] else { return }
        if openProgressShown[callID] != progress {
            openProgressShown[callID] = progress
            jobLine = "Still running: \(progress.summary)."
            log("Open request progress updated; job still running")
        }
        let now = ProcessInfo.processInfo.systemUptime
        guard spoken.progress != progress, now - spoken.at >= Self.progressSpeechInterval,
              let sender else { return }
        openProgressSpoken[callID] = (progress, now)
        do {
            try await sender.send([
                "toolResponse": [
                    "functionResponses": [[
                        "id": callID,
                        "name": OpenRequest.functionName,
                        "response": [
                            "status": "running",
                            "progress": progress.payload,
                            "summary": "Still running on the Mac: \(progress.summary). Not finished.",
                        ],
                        "willContinue": true,
                        "scheduling": "WHEN_IDLE",
                    ]],
                ],
            ])
        } catch {
            log("Open request progress stayed on screen; it could not be sent to the voice session")
        }
    }

    private func dispatchRejectedTool(callID: String, name: String) {
        guard handledToolCalls.insert(callID).inserted else { return }
        let generationAtCall = generation
        log("Rejected tool \(name); it was not sent to the Mac")
        Task { [weak self] in
            guard let self, self.generation == generationAtCall, self.active, let sender = self.sender else { return }
            try? await sender.send([
                "toolResponse": [
                    "functionResponses": [[
                        "id": callID,
                        "name": name,
                        "response": ["error": "That tool is outside this demo."],
                    ]],
                ],
            ])
        }
    }

    private func performMacPing(gateway: GatewayEndpoint?, requestKey: String) async -> (line: String, logLine: String, response: [String: Any]) {
        guard let gateway else {
            return (
                "I can't reach your Mac right now.",
                "Mac ping skipped; gateway was not configured",
                ["status": "unavailable", "error": "Mac gateway is not configured"]
            )
        }
        do {
            let job = try await gateway.runPing(requestKey: requestKey)
            return (describe(job), "Mac ping status=\(job.status) executionCount=\(job.executionCount)", toolPayload(job))
        } catch let error as GatewayError {
            let line: String
            switch error {
            case .unreachable:
                line = "I can't reach your Mac right now."
            case .unauthorized:
                line = "Mac ping failed: the gateway bearer was rejected."
            default:
                line = "Mac ping failed. Nothing was marked done."
            }
            return (line, "Mac ping failed without a job result", ["status": "failed", "error": line])
        } catch {
            return (
                "Mac ping failed. Nothing was marked done.",
                "Mac ping failed without a job result",
                ["status": "failed", "error": "Mac ping failed"]
            )
        }
    }

    private func performWeather(
        gateway: GatewayEndpoint?,
        requestKey: String,
        location: String
    ) async -> (line: String, logLine: String, response: [String: Any]) {
        guard let gateway else {
            return (
                "I can't reach your Mac right now. No weather.",
                "Weather skipped; gateway was not configured",
                ["status": "unavailable", "error": "Mac gateway is not configured"]
            )
        }
        do {
            let job = try await gateway.runWeather(requestKey: requestKey, location: location)
            let line = describeWeather(job)
            var response = toolPayload(job)
            response["summary"] = line
            return (line, "Weather status=\(job.status) executionCount=\(job.executionCount)", response)
        } catch let error as GatewayError {
            let line: String
            switch error {
            case .unreachable:
                line = "I can't reach your Mac right now. No weather."
            case .unauthorized:
                line = "The Mac refused the gateway bearer. No weather."
            default:
                line = "The weather lookup failed. No weather."
            }
            return (line, "Weather failed without a job result", ["status": "failed", "error": line])
        } catch {
            let line = "The weather lookup failed. No weather."
            return (line, "Weather failed without a job result", ["status": "failed", "error": line])
        }
    }

    private func describeWeather(_ job: GatewayJob) -> String {
        switch job.status {
        case "completed":
            guard let object = job.result as? [String: Any],
                  let place = object["location"] as? String,
                  let celsius = object["temperatureC"] as? String,
                  let condition = object["condition"] as? String else {
                return "The Mac answered without weather data. No weather."
            }
            var line = "\(place): \(celsius)°C, \(condition)"
            if let wind = object["windKmph"] as? String { line += ", wind \(wind) km/h" }
            if let humidity = object["humidity"] as? String { line += ", humidity \(humidity)%" }
            return line + "."
        case "failed":
            return "The weather lookup failed on the Mac. No weather."
        case "cancelled":
            return "The weather lookup was cancelled. No weather."
        case "interrupted":
            return "The weather lookup was interrupted on the Mac and was not run again. No weather."
        default:
            return "The weather lookup is \(job.status). No weather yet."
        }
    }

    private func performSend(
        gateway: GatewayEndpoint?,
        requestKey: String,
        recipient: String,
        text: String
    ) async -> (line: String, logLine: String, response: [String: Any]) {
        guard let gateway else {
            return (
                "I can't reach your Mac right now. Nothing was sent.",
                "iMessage send skipped; gateway was not configured",
                ["status": "unavailable", "accepted": false, "receivedByOtherPerson": false, "error": "Mac gateway is not configured"]
            )
        }
        do {
            let job = try await gateway.runSend(requestKey: requestKey, recipient: recipient, text: text)
            let line = describeSend(job)
            var response = toolPayload(job)
            response["accepted"] = (job.result as? [String: Any])?["accepted"] as? Bool ?? false
            response["receivedByOtherPerson"] = false
            response["summary"] = line
            return (line, "iMessage send status=\(job.status) executionCount=\(job.executionCount)", response)
        } catch let error as GatewayError {
            let line = sendFailureLine(error)
            return (line, "iMessage send refused before a job result", ["status": "refused", "accepted": false, "receivedByOtherPerson": false, "error": line])
        } catch {
            let line = "Messages did not accept the request. Nothing was sent."
            return (line, "iMessage send failed without a job result", ["status": "failed", "accepted": false, "receivedByOtherPerson": false, "error": line])
        }
    }

    private func sendFailureLine(_ error: GatewayError) -> String {
        switch error {
        case .unreachable:
            return "I can't reach your Mac right now. Nothing was sent."
        case .unauthorized:
            return "The Mac refused the gateway bearer. Nothing was sent."
        case .commandRejected(let message):
            let folded = message.lowercased()
            if folded.contains("nobody matches")
                || folded.contains("several contacts")
                || folded.contains("no imessage address")
                || folded.contains("contacts could not be read")
                || folded.contains("no longer matches") {
                return message
            }
            if folded.contains("confirmation") {
                return "The Mac is still waiting for a spoken yes. Nothing was sent."
            }
            return "Messages did not accept the request. Nothing was sent."
        default:
            return "Messages did not accept the request. Nothing was sent."
        }
    }

    private func describeSend(_ job: GatewayJob) -> String {
        switch job.status {
        case "completed":
            let accepted = (job.result as? [String: Any])?["accepted"] as? Bool == true
            if accepted {
                return "Messages accepted the request. That does not mean the other person received it. Ran \(job.executionCount) time."
            }
            return "Messages did not accept the request. It was not sent again."
        case "failed":
            return "Messages did not accept the request. It was not sent again."
        case "cancelled":
            return "The send was cancelled before Messages accepted it."
        case "interrupted":
            return "The send was interrupted on the Mac and was not run again."
        default:
            return "The send is \(job.status). Messages has not accepted it yet."
        }
    }

    /// A new Start reads every open request the phone already has. It does not submit their words.
    private func adoptRememberedOpenJobs(_ gateway: GatewayEndpoint) async {
        for id in OpenJobStore.load() {
            do {
                let job = try await gateway.readJob(id: id)
                if let command = job.command, command != OpenRequest.command {
                    OpenJobStore.remove(id)
                    log("Stored job was not an open request; it was left alone")
                    continue
                }
                if job.isTerminal {
                    log("Open request already finished status=\(job.status) executionCount=\(job.executionCount); it was not started again")
                    sayOpenResult(job)
                    continue
                }
                if !runningOpenJobIDs.contains(job.id) { runningOpenJobIDs.append(job.id) }
                jobLine = describeOpen(job)
                log("Open request resumed status=\(job.status) executionCount=\(job.executionCount)")
                watchRememberedOpenJob(gateway: gateway, id: job.id)
            } catch GatewayError.unreachable {
                if !runningOpenJobIDs.contains(id) { runningOpenJobIDs.append(id) }
                jobLine = OpenResume.uncheckedLine
                log("Open request kept its job id; the next check reads that job")
                watchRememberedOpenJob(gateway: gateway, id: id)
            } catch {
                OpenJobStore.remove(id)
                log("Open request id was not on the Mac; it was not started again")
            }
        }
    }

    /// Reads one remembered job until it finishes, then says its result. It does not submit the words.
    private func watchRememberedOpenJob(gateway: GatewayEndpoint, id: String) {
        openWatches[id]?.cancel()
        let generationAtWatch = generation
        openWatches[id] = Task { [weak self] in
            while !Task.isCancelled {
                guard let self, self.generation == generationAtWatch else { return }
                do {
                    let job = try await gateway.readJob(id: id)
                    if Task.isCancelled || self.generation != generationAtWatch { return }
                    if let command = job.command, command != OpenRequest.command {
                        self.forgetOpenJob(id)
                        return
                    }
                    if job.isTerminal {
                        self.sayOpenResult(job)
                        return
                    }
                    if !self.runningOpenJobIDs.contains(id) { self.runningOpenJobIDs.append(id) }
                    if let callID = self.openCallIDs[id], let progress = job.progress {
                        await self.reportOpenProgress(progress, callID: callID, generationAtCall: generationAtWatch)
                    } else if self.openProgressShown[id] != job.progress, !self.stoppedOpenJobIDs.contains(id) {
                        self.openProgressShown[id] = job.progress
                        self.jobLine = self.describeOpen(job)
                    }
                } catch GatewayError.unreachable {
                    if Task.isCancelled || self.generation != generationAtWatch { return }
                    if self.jobLine.isEmpty { self.jobLine = OpenResume.uncheckedLine }
                } catch {
                    if Task.isCancelled || self.generation != generationAtWatch { return }
                    self.log("Open request id was not on the Mac; it was not started again")
                    self.forgetOpenJob(id)
                    return
                }
                try? await Task.sleep(for: .seconds(1))
            }
        }
    }

    /// Says one finished job's real result once. A job started in this voice session answers its own
    /// open_request call. A job from an earlier session is said as a Mac update once the session is ready.
    /// The id stays stored until the live model accepts the result. A progress line is not sent here.
    private func sayOpenResult(_ job: GatewayJob) {
        guard job.isTerminal, !saidOpenJobIDs.contains(job.id), !sayingOpenJobIDs.contains(job.id) else { return }
        let callID = openCallIDs[job.id]
        runningOpenJobIDs.removeAll { $0 == job.id }
        openWatches[job.id]?.cancel()
        openWatches[job.id] = nil
        openProgressShown[job.id] = nil
        let line = describeOpen(job)
        jobLine = line
        log("Open request status=\(job.status) executionCount=\(job.executionCount)")
        guard ready, let sender else {
            if !pendingOpenResults.contains(where: { $0.id == job.id }) { pendingOpenResults.append(job) }
            return
        }
        sayingOpenJobIDs.insert(job.id)
        var response = toolPayload(job)
        if job.status == "completed", let preview = previewPath(job) {
            response["previewPath"] = preview
        }
        response["summary"] = line
        let message: [String: Any]
        if let callID {
            message = [
                "toolResponse": [
                    "functionResponses": [[
                        "id": callID,
                        "name": OpenRequest.functionName,
                        "response": response,
                        "willContinue": false,
                        "scheduling": "INTERRUPT",
                    ]],
                ],
            ]
        } else {
            message = [
                "clientContent": [
                    "turns": [[
                        "role": "user",
                        "parts": [["text": "\(OpenResume.updatePrefix) an earlier open request is \(job.status). Say this result: \(line)"]],
                    ]],
                    "turnComplete": true,
                ],
            ]
        }
        Task { [weak self] in
            var sent = false
            for _ in 0..<3 {
                do {
                    try await sender.send(message)
                    sent = true
                    break
                } catch {
                    try? await Task.sleep(for: .milliseconds(250))
                }
            }
            guard let self else { return }
            self.sayingOpenJobIDs.remove(job.id)
            if sent {
                self.saidOpenJobIDs.insert(job.id)
                self.stoppedOpenJobIDs.remove(job.id)
                if let callID {
                    self.openCallIDs[job.id] = nil
                    self.openProgressShown[callID] = nil
                    self.openProgressSpoken[callID] = nil
                }
                OpenJobStore.remove(job.id)
            } else {
                self.log("Open request result stayed on screen; it could not be sent to the voice session")
            }
        }
    }

    /// Reads the Mac's current open requests and watches any this phone does not already have.
    /// It does not submit their words. A lost list leaves the remembered jobs alone.
    private func adoptListedOpenRequests(_ gateway: GatewayEndpoint) async {
        do {
            let requests = try await gateway.listOpenRequests()
            watchListedOpenRequests(requests, gateway: gateway)
        } catch {
            log("Open requests on the Mac could not be listed; remembered jobs are still checked")
        }
    }

    private func watchListedOpenRequests(_ requests: [ListedOpenRequest], gateway: GatewayEndpoint) {
        for request in requests {
            OpenJobStore.add(request.id)
            if !runningOpenJobIDs.contains(request.id) { runningOpenJobIDs.append(request.id) }
            if openWatches[request.id] == nil {
                watchRememberedOpenJob(gateway: gateway, id: request.id)
            }
        }
    }

    private func dispatchList(callID: String) {
        guard handledToolCalls.insert(callID).inserted else { return }
        let generationAtCall = generation
        let gateway = activeGateway
        Task { [weak self] in
            guard let self else { return }
            let outcome = await self.performList(gateway: gateway)
            guard self.generation == generationAtCall else { return }
            if let gateway, case .listed(let requests) = outcome.kind {
                self.watchListedOpenRequests(requests, gateway: gateway)
            }
            self.jobLine = outcome.line
            self.log(outcome.logLine)
            guard self.active, let sender = self.sender else { return }
            do {
                try await sender.send([
                    "toolResponse": [
                        "functionResponses": [[
                            "id": callID,
                            "name": OpenList.functionName,
                            "response": outcome.response,
                        ]],
                    ],
                ])
            } catch {
                self.log("Open request list stayed on screen; it could not be sent back to the voice session")
            }
        }
    }

    private enum ListKind {
        case listed([ListedOpenRequest])
        case failed
    }

    private func performList(gateway: GatewayEndpoint?) async -> (line: String, logLine: String, response: [String: Any], kind: ListKind) {
        guard let gateway else {
            let line = "I can't reach your Mac right now."
            return (line, "Open request list skipped; gateway was not configured", ["status": "unavailable", "error": line], .failed)
        }
        do {
            let requests = try await gateway.listOpenRequests()
            if requests.isEmpty {
                return (OpenStop.idleLine, "Open request list was empty", ["status": "completed", "count": 0, "summary": OpenStop.idleLine], .listed(requests))
            }
            let summary = requests.map(\.summary).joined(separator: "\n")
            return (
                summary,
                "Open request list count=\(requests.count)",
                ["status": "completed", "count": requests.count, "summary": summary],
                .listed(requests)
            )
        } catch {
            let line = "I can't reach your Mac right now."
            return (line, "Open request list failed", ["status": "failed", "error": line], .failed)
        }
    }

    private func sayPendingOpenResults() {
        let pending = pendingOpenResults
        pendingOpenResults.removeAll()
        for job in pending { sayOpenResult(job) }
    }

    private func forgetOpenJob(_ id: String) {
        runningOpenJobIDs.removeAll { $0 == id }
        openCallIDs[id] = nil
        openWatches[id]?.cancel()
        openWatches[id] = nil
        openProgressShown[id] = nil
        stoppedOpenJobIDs.remove(id)
        OpenJobStore.remove(id)
    }

    private enum OpenOutcome {
        case finished(GatewayJob)
        /// The first wait ended with the job still running. The same id is read again.
        case running(GatewayJob)
        /// No job came back. Nothing was started on the Mac by this call.
        case notStarted(line: String, logLine: String, response: [String: Any])
    }

    private func performCreate(
        gateway: GatewayEndpoint?,
        requestKey: String,
        title: String,
        start: String,
        end: String
    ) async -> (line: String, logLine: String, response: [String: Any]) {
        guard let gateway else {
            return (
                "I can't reach your Mac right now. Nothing was created.",
                "Calendar event skipped; gateway was not configured",
                ["status": "unavailable", "created": false, "error": "Mac gateway is not configured"]
            )
        }
        do {
            let job = try await gateway.runCreate(requestKey: requestKey, title: title, start: start, end: end)
            let line = describeCalendar(job)
            var response = toolPayload(job)
            response["created"] = (job.result as? [String: Any])?["created"] as? Bool ?? false
            response["summary"] = line
            return (line, "Calendar event status=\(job.status) executionCount=\(job.executionCount)", response)
        } catch let error as GatewayError {
            let line = calendarFailureLine(error)
            return (line, "Calendar event refused before a job result", ["status": "refused", "created": false, "error": line])
        } catch {
            let line = "Calendar did not create the event. Nothing was created."
            return (line, "Calendar event failed without a job result", ["status": "failed", "created": false, "error": line])
        }
    }

    private func calendarFailureLine(_ error: GatewayError) -> String {
        switch error {
        case .unreachable:
            return "I can't reach your Mac right now. Nothing was created."
        case .unauthorized:
            return "The Mac refused the gateway bearer. Nothing was created."
        case .commandRejected(let message):
            let folded = message.lowercased()
            if folded.contains("confirmation") {
                return "The Mac is still waiting for a spoken yes. Nothing was created."
            }
            if folded.contains("permission") {
                return message
            }
            return "Calendar did not create the event. Nothing was created."
        default:
            return "Calendar did not create the event. Nothing was created."
        }
    }

    private func describeCalendar(_ job: GatewayJob) -> String {
        switch job.status {
        case "completed":
            let created = (job.result as? [String: Any])?["created"] as? Bool == true
            let title = (job.result as? [String: Any])?["title"] as? String ?? "the event"
            let start = (job.result as? [String: Any])?["start"] as? String ?? ""
            let end = (job.result as? [String: Any])?["end"] as? String ?? ""
            let alreadyPresent = (job.result as? [String: Any])?["alreadyPresent"] as? Bool == true
            if alreadyPresent {
                return "That event is already on the calendar. It was not created again."
            }
            if created {
                return "Calendar created \(title), \(start) to \(end). Ran \(job.executionCount) time."
            }
            return "Calendar did not create the event. It was not created again."
        case "failed":
            if let error = job.error, error.localizedCaseInsensitiveContains("permission") {
                return error
            }
            return "Calendar did not create the event. It was not created again."
        case "cancelled":
            return "The event was cancelled before Calendar created it."
        case "interrupted":
            return "The event was interrupted on the Mac and was not created again."
        default:
            return "The event is \(job.status). Calendar has not created it yet."
        }
    }

    private func performNote(
        gateway: GatewayEndpoint?,
        requestKey: String,
        title: String,
        text: String
    ) async -> (line: String, logLine: String, response: [String: Any]) {
        guard let gateway else {
            return (
                "I can't reach your Mac right now. Nothing was created.",
                "Note skipped; gateway was not configured",
                ["status": "unavailable", "created": false, "error": "Mac gateway is not configured"]
            )
        }
        do {
            let job = try await gateway.runNote(requestKey: requestKey, title: title, text: text)
            let line = describeNote(job)
            var response = toolPayload(job)
            response["created"] = (job.result as? [String: Any])?["created"] as? Bool ?? false
            response["summary"] = line
            return (line, "Note status=\(job.status) executionCount=\(job.executionCount)", response)
        } catch let error as GatewayError {
            let line = createdFailureLine(error, app: "Notes", noun: "note")
            return (line, "Note refused before a job result", ["status": "refused", "created": false, "error": line])
        } catch {
            let line = "Notes did not create the note. Nothing was created."
            return (line, "Note failed without a job result", ["status": "failed", "created": false, "error": line])
        }
    }

    private func performReminder(
        gateway: GatewayEndpoint?,
        requestKey: String,
        title: String,
        when: String
    ) async -> (line: String, logLine: String, response: [String: Any]) {
        guard let gateway else {
            return (
                "I can't reach your Mac right now. Nothing was created.",
                "Reminder skipped; gateway was not configured",
                ["status": "unavailable", "created": false, "error": "Mac gateway is not configured"]
            )
        }
        do {
            let job = try await gateway.runReminder(requestKey: requestKey, title: title, when: when)
            let line = describeReminder(job)
            var response = toolPayload(job)
            response["created"] = (job.result as? [String: Any])?["created"] as? Bool ?? false
            response["summary"] = line
            return (line, "Reminder status=\(job.status) executionCount=\(job.executionCount)", response)
        } catch let error as GatewayError {
            let line = createdFailureLine(error, app: "Reminders", noun: "reminder")
            return (line, "Reminder refused before a job result", ["status": "refused", "created": false, "error": line])
        } catch {
            let line = "Reminders did not create the reminder. Nothing was created."
            return (line, "Reminder failed without a job result", ["status": "failed", "created": false, "error": line])
        }
    }

    private func performMail(
        gateway: GatewayEndpoint?,
        requestKey: String,
        recipient: String,
        subject: String,
        text: String
    ) async -> (line: String, logLine: String, response: [String: Any]) {
        guard let gateway else {
            return (
                "I can't reach your Mac right now. Nothing was sent.",
                "Mail skipped; gateway was not configured",
                ["status": "unavailable", "accepted": false, "received": false, "error": "Mac gateway is not configured"]
            )
        }
        do {
            let job = try await gateway.runMail(requestKey: requestKey, recipient: recipient, subject: subject, text: text)
            let line = describeMail(job)
            var response = toolPayload(job)
            response["accepted"] = (job.result as? [String: Any])?["accepted"] as? Bool ?? false
            response["received"] = false
            response["summary"] = line
            return (line, "Mail status=\(job.status) executionCount=\(job.executionCount)", response)
        } catch let error as GatewayError {
            let line = mailFailureLine(error)
            return (line, "Mail refused before a job result", ["status": "refused", "accepted": false, "received": false, "error": line])
        } catch {
            let line = "Mail did not accept the request. Nothing was sent."
            return (line, "Mail failed without a job result", ["status": "failed", "accepted": false, "received": false, "error": line])
        }
    }

    private func createdFailureLine(_ error: GatewayError, app: String, noun: String) -> String {
        switch error {
        case .unreachable:
            return "I can't reach your Mac right now. Nothing was created."
        case .unauthorized:
            return "The Mac refused the gateway bearer. Nothing was created."
        case .commandRejected(let message):
            let folded = message.lowercased()
            if folded.contains("nothing was created") || folded.contains("permission") {
                return message
            }
            if folded.contains("confirmation") {
                return "The Mac is still waiting for a spoken yes. Nothing was created."
            }
            return "\(app) did not create the \(noun). Nothing was created."
        default:
            return "\(app) did not create the \(noun). Nothing was created."
        }
    }

    private func mailFailureLine(_ error: GatewayError) -> String {
        switch error {
        case .unreachable:
            return "I can't reach your Mac right now. Nothing was sent."
        case .unauthorized:
            return "The Mac refused the gateway bearer. Nothing was sent."
        case .commandRejected(let message):
            let folded = message.lowercased()
            if folded.contains("nothing was sent") || folded.contains("permission") {
                return message
            }
            if folded.contains("confirmation") {
                return "The Mac is still waiting for a spoken yes. Nothing was sent."
            }
            return "Mail did not accept the request. Nothing was sent."
        default:
            return "Mail did not accept the request. Nothing was sent."
        }
    }

    private func describeNote(_ job: GatewayJob) -> String {
        switch job.status {
        case "completed":
            let created = (job.result as? [String: Any])?["created"] as? Bool == true
            let title = (job.result as? [String: Any])?["title"] as? String ?? "the note"
            if created {
                return "Notes created \(title). Ran \(job.executionCount) time."
            }
            return "Notes did not create the note. It was not created again."
        case "failed":
            if let error = job.error, error.localizedCaseInsensitiveContains("permission") { return error }
            return "Notes did not create the note. It was not created again."
        case "cancelled":
            return "The note was cancelled before Notes created it."
        case "interrupted":
            return "The note was interrupted on the Mac and was not created again."
        default:
            return "The note is \(job.status). Notes has not created it yet."
        }
    }

    private func describeReminder(_ job: GatewayJob) -> String {
        switch job.status {
        case "completed":
            let created = (job.result as? [String: Any])?["created"] as? Bool == true
            let title = (job.result as? [String: Any])?["title"] as? String ?? "the reminder"
            let when = (job.result as? [String: Any])?["when"] as? String ?? ""
            if created {
                if when.isEmpty {
                    return "Reminders created \(title). Ran \(job.executionCount) time."
                }
                return "Reminders created \(title) for \(when). Ran \(job.executionCount) time."
            }
            return "Reminders did not create the reminder. It was not created again."
        case "failed":
            if let error = job.error, error.localizedCaseInsensitiveContains("permission") { return error }
            return "Reminders did not create the reminder. It was not created again."
        case "cancelled":
            return "The reminder was cancelled before Reminders created it."
        case "interrupted":
            return "The reminder was interrupted on the Mac and was not created again."
        default:
            return "The reminder is \(job.status). Reminders has not created it yet."
        }
    }

    private func describeMail(_ job: GatewayJob) -> String {
        switch job.status {
        case "completed":
            let accepted = (job.result as? [String: Any])?["accepted"] as? Bool == true
            if accepted {
                return "\(job.resultLine) Ran \(job.executionCount) time."
            }
            return "Mail did not accept the request. It was not sent again."
        case "failed":
            if let error = job.error, error.localizedCaseInsensitiveContains("permission") { return error }
            return "Mail did not accept the request. It was not sent again."
        case "cancelled":
            return "The email was cancelled before Mail accepted it."
        case "interrupted":
            return "The email was interrupted on the Mac and was not sent again."
        default:
            return "The email is \(job.status). Mail has not accepted it yet."
        }
    }

    private func performOpen(
        gateway: GatewayEndpoint?,
        requestKey: String,
        text: String,
        onAccepted: @escaping (GatewayJob) async -> Void,
        onProgress: @escaping (GatewayProgress) async -> Void
    ) async -> OpenOutcome {
        guard let gateway else {
            return .notStarted(
                line: "I can't reach your Mac right now. No file path.",
                logLine: "Open request skipped; gateway was not configured",
                response: ["status": "unavailable", "error": "Mac gateway is not configured"]
            )
        }
        do {
            let job = try await gateway.runOpen(
                requestKey: requestKey,
                text: text,
                onAccepted: onAccepted,
                onProgress: onProgress
            )
            return job.isTerminal ? .finished(job) : .running(job)
        } catch let error as GatewayError {
            let line: String
            switch error {
            case .unreachable:
                line = "I can't reach your Mac right now. No file path."
            case .unauthorized:
                line = "The Mac refused the gateway bearer. No file path."
            default:
                line = "The request failed. No file path."
            }
            return .notStarted(line: line, logLine: "Open request failed without a job result", response: ["status": "failed", "error": line])
        } catch {
            let line = "The request failed. No file path."
            return .notStarted(line: line, logLine: "Open request failed without a job result", response: ["status": "failed", "error": line])
        }
    }

    private func openOutcomeSuffix(_ job: GatewayJob) -> String {
        guard let object = job.result as? [String: Any],
              let outcome = object["outcome"] as? String else { return "" }
        let trimmed = outcome.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty { return "" }
        return " " + trimmed
    }

    private func previewPath(_ job: GatewayJob) -> String? {
        guard let object = job.result as? [String: Any],
              let preview = object["previewPath"] as? String,
              !preview.isEmpty else { return nil }
        return preview
    }

    private func describeOpen(_ job: GatewayJob) -> String {
        switch job.status {
        case "completed":
            if let preview = previewPath(job) {
                return "The file is on this Mac at \(preview). Ran \(job.executionCount) time." + openOutcomeSuffix(job)
            }
            return "The request finished without a local file." + openOutcomeSuffix(job)
        case "failed":
            if let error = job.error, !error.isEmpty {
                return "The request failed on the Mac: \(error)"
            }
            return "The request failed. No file path."
        case "cancelled":
            return OpenStop.stoppedLine
        case "interrupted":
            return "The request was interrupted on the Mac and was not run again. No file path."
        default:
            if let progress = job.progress {
                return "The request is still \(job.status) on the Mac: \(progress.summary). No file path yet."
            }
            return "The request has started. It is \(job.status). No file path yet."
        }
    }

    private func describe(_ job: GatewayJob) -> String {
        switch job.status {
        case "completed":
            return "Mac ping finished. \(job.resultLine) Ran \(job.executionCount) time."
        case "failed":
            return "Mac ping failed: \(job.error ?? "unknown"). Nothing was marked done."
        case "cancelled":
            return "Mac ping was cancelled."
        case "interrupted":
            return "Mac ping was interrupted on the Mac and was not run again."
        default:
            return "Mac ping is \(job.status)."
        }
    }

    private func toolPayload(_ job: GatewayJob) -> [String: Any] {
        var payload: [String: Any] = [
            "status": job.status,
            "executionCount": job.executionCount,
        ]
        if let result = job.result { payload["result"] = result }
        if let error = job.error { payload["error"] = error }
        if job.status == "completed" { payload["summary"] = job.resultLine }
        return payload
    }
}
