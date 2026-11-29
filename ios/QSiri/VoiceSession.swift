import Foundation
import AVFoundation
import Combine
import UIKit

@MainActor
final class VoiceSession: ObservableObject {
    private static let systemInstructions = """
    You are Q-Siri on Tim's iPhone. You have five Mac tools: mac_ping, current_weather, send_imessage, open_request, and stop_request.

    mac_ping pings the Mac gateway and returns that gateway's real job status, result, and executionCount. When the user asks you to ping the Mac or check that the Mac gateway is up, call mac_ping. Say only what the tool result contains. Never claim the Mac answered if the tool failed, is unreachable, or is still running.

    current_weather asks the Mac for the current weather in one place. When the user asks about the weather now, call current_weather once with the place they named. If they did not name a place, ask which city. Do not guess one. Say only the temperature, condition, wind, and humidity in the tool result. If the result says it failed, is still running, or the Mac is unreachable, say that and do not describe any weather. You have no forecast; say so if asked.

    send_imessage asks the Mac to send one iMessage. Ask for one recipient and the exact text when either is missing. The recipient is the phone number or email the user says. Do not invent either. Repeat that recipient and that exact text, then wait. Call send_imessage only after the user says yes to that same recipient and that same text. Call it once. If the result says Messages accepted the request, say that. Do not say the other person received it. If the result says the test contact is not named, or the recipient was refused, say that and stop. Do not call the tool again for that request. The same yes must not send twice. A different message needs its own recipient, text, repeat, and yes.

    open_request hands the user's own words to the Mac as one open-ended request. When the user asks for something that is not a ping, not the weather, and not a confirmed iMessage, call open_request once with those words. It runs in the background. Tell them it has started and keep the conversation going. While it runs you may get open_request updates with status running and a progress line from the Mac. Say that line in a few words and that it is still running. Progress is not a result. Even 100 percent does not mean it is finished. If no update has come, do not guess what the Mac is doing. It is finished only when an update has status completed, failed, or interrupted. Then say that result, not an earlier progress line. If the status is cancelled, say the request was stopped. Do not say the work finished, and do not invent a file. Say a local file path only when the tool result includes previewPath. If there is no previewPath, say there is no file yet. Do not invent a URL. If a request is already running, including after a new Start, the tool reads that same job and does not start the work again. Say that status. A finished job stays finished.

    stop_request stops the open request that is already running. When the user says stop, call stop_request once. Do not call it to cancel the weather, a message, or a calendar event. Do not send anything. If the result summary is "The request was stopped.", say that. Do not say the work finished, and do not invent a file. If the summary is "Nothing is running.", say that. Keep listening. The microphone stays open.

    Do not read messages, open chats, or run any other command.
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
    private var settlingAudio = false
    private var capturedPackets = 0
    private var uploadedBytes = 0
    private var receivedMessages = 0
    private var receivedAudioBytes = 0
    private var playedChunks = 0
    private var peakRMS: Float = 0
    private var sender: WebSocketSender?
    private var activeGateway: GatewayEndpoint?
    private var handledToolCalls = Set<String>()
    private var macToolInFlight = 0
    private var openProgressShown: [String: GatewayProgress] = [:]
    private var openProgressSpoken: [String: (progress: GatewayProgress?, at: TimeInterval)] = [:]
    private var runningOpenJobID: String?
    private var openWatch: Task<Void, Never>?
    private var awaitingOpenID = false
    private var openRequestLive = false
    private var openStopAnnounced = false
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

    init() {
        gatewayURL = UserDefaults.standard.string(forKey: Self.gatewayURLKey) ?? ""
        gatewayToken = GatewayKeychain.load() ?? ""
        let center = NotificationCenter.default
        for name in [AVAudioSession.routeChangeNotification, AVAudioSession.interruptionNotification,
                     AVAudioSession.mediaServicesWereResetNotification] {
            observers.append(center.addObserver(forName: name, object: nil, queue: .main) { [weak self] note in
                let event = note.name.rawValue
                let isRouteChange = note.name == AVAudioSession.routeChangeNotification
                Task { @MainActor in
                    guard let self, self.active, self.ready else { return }
                    let currentRoute = self.audio.route
                    if isRouteChange {
                        if currentRoute == self.route { return }
                        self.route = currentRoute
                        // AirPods HFP renegotiates sample rate/ports right after start;
                        // do not kill the session until the first mic packet lands.
                        if self.settlingAudio {
                            self.log("Route settled during startup: \(currentRoute)")
                            return
                        }
                        self.stop("Audio event: \(event). Check route and restart with a fresh token.")
                        return
                    }
                    self.route = currentRoute
                    self.stop("Audio event: \(event). Check route and restart with a fresh token.")
                }
            })
        }
        observers.append(center.addObserver(forName: UIApplication.protectedDataWillBecomeUnavailableNotification,
                                             object: nil, queue: .main) { [weak self] _ in
            Task { @MainActor in self?.log("Device locked/protected data unavailable") }
        })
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
        runningOpenJobID = nil
        awaitingOpenID = false
        openRequestLive = false
        openStopAnnounced = false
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
                    await self.adoptRememberedOpenJob(endpoint)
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
        if let toolCall = object["toolCall"] as? [String: Any] {
            acceptToolCall(toolCall)
        }
        if object["error"] != nil { stop("Gemini rejected session. Verify Live access/model/quota; no automatic retry."); return }
        if object["goAway"] != nil { stop("Server session expiring. Restart with a fresh token."); return }
        if object["setupComplete"] != nil, !ready {
            startupTimeout?.cancel()
            log("Gemini setup accepted; starting audio engine")
            let stream = try audio.start { [weak self] in
                Task { @MainActor in
                    guard let self, self.active, self.generation == id else { return }
                    self.stop("Microphone conversion or send backlog failed; session stopped.")
                }
            }
            ready = true
            settlingAudio = true
            route = audio.route
            status = "Starting audio — waiting for microphone"
            log("Setup accepted; \(route)")
            log(audio.formatDescription)
            // AirPods HFP often stops the graph before the first diagnostic tick;
            // recover immediately so the first reply is not delayed ~2–5 s.
            if !recoverStartupGraphIfNeeded() { return }
            let settleDeadline = ProcessInfo.processInfo.systemUptime + 8
            diagnosticsTask = Task { [weak self] in
                var lastStatusLog = ProcessInfo.processInfo.systemUptime
                while !Task.isCancelled {
                    let settlePoll = self?.settlingAudio == true
                    try? await Task.sleep(for: .milliseconds(settlePoll ? 250 : 2000))
                    guard !Task.isCancelled, let self, self.active, self.generation == id else { return }
                    if self.settlingAudio, self.capturedPackets == 0,
                       ProcessInfo.processInfo.systemUptime >= settleDeadline {
                        self.stop("Audio startup did not produce microphone packets within 8 seconds. Check AirPods route and restart with a fresh token.")
                        return
                    }
                    if !self.recoverStartupGraphIfNeeded() { return }
                    let now = ProcessInfo.processInfo.systemUptime
                    guard now - lastStatusLog >= 2 else { continue }
                    lastStatusLog = now
                    let db = Int(20 * log10(max(self.peakRMS, 0.000001)))
                    self.log("Audio: captured=\(self.capturedPackets) packets uploaded=\(self.uploadedBytes) bytes peak=\(db)dBFS received=\(self.receivedMessages) messages audio=\(self.receivedAudioBytes) bytes played=\(self.playedChunks) chunks queued=\(String(format: "%.2f", self.audio.bufferedSeconds))s")
                    if self.capturedPackets == 0 { self.log("No converted microphone packets yet; check input device/permission and runtime") }
                    self.peakRMS = 0
                }
            }
            sendTask = Task { [weak self] in
                guard let self else { return }
                do {
                    for await packet in stream {
                        guard !Task.isCancelled, self.active, self.generation == id else { break }
                        self.capturedPackets += 1
                        self.peakRMS = max(self.peakRMS, packet.rms)
                        if packet.voiced {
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
            deadline = Task { [weak self] in
                try? await Task.sleep(for: .seconds(480))
                guard !Task.isCancelled, let self, self.generation == id else { return }
                self.stop("Eight-minute prototype session limit. Mint a fresh token to restart.")
            }
        }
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
        if content["turnComplete"] as? Bool == true {
            awaitingFirstAudio = true
            speechEnd = nil
            lastVoice = nil
            log("Model turn complete")
        }
    }

    // Returns false when recovery failed and the session was stopped.
    private func recoverStartupGraphIfNeeded() -> Bool {
        guard active, !audio.isRunning else { return true }
        if capturedPackets == 0, receivedAudioBytes == 0, !retriedInitialGraph {
            retriedInitialGraph = true
            do {
                try audio.restartInitialGraph()
                route = audio.route
                log("Initial audio graph restarted once; route and capture format unchanged")
                return true
            } catch {
                stop("Audio startup recovery failed or route/format changed. Restart with a fresh token.")
                return false
            }
        }
        if settlingAudio, capturedPackets == 0, receivedAudioBytes == 0 {
            do {
                try audio.restartInitialGraph(allowRouteLabelChange: true)
                retriedInitialGraph = true
                route = audio.route
                log("Audio graph restarted after startup route settle; capture format unchanged")
                return true
            } catch {
                log("Audio engine still stopped while route settles; waiting for first microphone packet")
                return true
            }
        }
        stop("Audio engine stopped after setup. Check audio route and restart with a fresh token.")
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
        startupTimeout?.cancel(); startupTimeout = nil
        sender = nil
        activeGateway = nil
        socket?.cancel(with: .normalClosure, reason: nil); socket = nil
        connection?.invalidateAndCancel(); connection = nil
        audio.stop()
        speechEnd = nil; lastVoice = nil; awaitingFirstAudio = true; turn = 0
        retriedInitialGraph = false
        settlingAudio = false
        capturedPackets = 0; uploadedBytes = 0; receivedMessages = 0
        receivedAudioBytes = 0; playedChunks = 0; peakRMS = 0
        macToolInFlight = 0
        openProgressShown.removeAll()
        openProgressSpoken.removeAll()
        openWatch?.cancel()
        openWatch = nil
        runningOpenJobID = nil
        awaitingOpenID = false
        openRequestLive = false
        openStopAnnounced = false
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
                            "description": "Send one iMessage after the user has heard the recipient and the exact text and said yes. Call it once. accepted means Messages took the request. It does not mean the other person received it.",
                            "parameters": [
                                "type": "OBJECT",
                                "properties": [
                                    "recipient": [
                                        "type": "STRING",
                                        "description": "The phone number or email the user confirmed.",
                                    ],
                                    "text": [
                                        "type": "STRING",
                                        "description": "The exact text the user confirmed.",
                                    ],
                                ],
                                "required": ["recipient", "text"],
                            ],
                        ],
                        [
                            "name": OpenRequest.functionName,
                            "description": "Hand the user's words to the Mac as one open-ended request. It runs in the background: say it has started and keep talking. Updates with status running carry the Mac's progress line and are not a result. Say a local file path only when the result includes previewPath.",
                            "behavior": "NON_BLOCKING",
                            "parameters": [
                                "type": "OBJECT",
                                "properties": [
                                    "request": [
                                        "type": "STRING",
                                        "description": "The user's words, unchanged.",
                                    ],
                                ],
                                "required": ["request"],
                            ],
                        ],
                        [
                            "name": OpenStop.functionName,
                            "description": "Stop the open request that is already running. Call it once when the user says stop. Do not use it for weather, a message, or a calendar event. Nothing is sent. If nothing is running, the result says so. The microphone stays open.",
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
            } else if name == OpenRequest.functionName {
                dispatchOpen(callID: callID, args: call["args"] as? [String: Any] ?? [:])
            } else if name == OpenStop.functionName {
                dispatchStop(callID: callID)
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
                "error": "Ask for the missing recipient or exact text, repeat both, and wait for yes. Nothing was sent.",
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

    private func dispatchOpen(callID: String, args: [String: Any]) {
        guard handledToolCalls.insert(callID).inserted else { return }
        let generationAtCall = generation
        let request = (args["request"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let gateway = activeGateway
        if let remembered = runningOpenJobID ?? OpenJobStore.load() {
            Task { [weak self] in
                guard let self else { return }
                let held = await self.answerWithSameOpenJob(
                    callID: callID,
                    gateway: gateway,
                    jobID: remembered,
                    generationAtCall: generationAtCall
                )
                guard self.generation == generationAtCall, !held else { return }
                guard !request.isEmpty else {
                    self.refuseEmptyOpen(callID: callID, generationAtCall: generationAtCall)
                    return
                }
                self.beginOpen(callID: callID, request: request, gateway: gateway, generationAtCall: generationAtCall)
            }
            return
        }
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

    private func beginOpen(callID: String, request: String, gateway: GatewayEndpoint?, generationAtCall: UUID) {
        openWatch?.cancel()
        openWatch = nil
        let requestKey = OpenRequest.requestKey(callID: callID)
        macToolInFlight += 1
        jobLine = "Working on that."
        openProgressSpoken[callID] = (nil, ProcessInfo.processInfo.systemUptime)
        publishListeningStatus()
        log("Open request accepted; voice stays live")
        awaitingOpenID = true
        Task { [weak self] in
            guard let self else { return }
            let outcome = await self.performOpen(gateway: gateway, requestKey: requestKey, text: request, onAccepted: { [weak self] job in
                await self?.noteOpenAccepted(job)
            }) { [weak self] progress in
                await self?.reportOpenProgress(progress, callID: callID, generationAtCall: generationAtCall)
            }
            guard self.generation == generationAtCall else { return }
            self.openProgressShown[callID] = nil
            self.openProgressSpoken[callID] = nil
            self.awaitingOpenID = false
            if let keep = outcome.keepJobID {
                self.runningOpenJobID = keep
                self.openRequestLive = true
                OpenJobStore.save(keep)
            } else {
                self.openRequestLive = false
                if self.runningOpenJobID != nil {
                    self.runningOpenJobID = nil
                }
                if outcome.clearStored {
                    OpenJobStore.clear()
                }
            }
            self.macToolInFlight = max(0, self.macToolInFlight - 1)
            if !self.openStopAnnounced {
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
                            "name": OpenRequest.functionName,
                            "response": outcome.response,
                            "willContinue": false,
                            "scheduling": "WHEN_IDLE",
                        ]],
                    ],
                ])
            } catch {
                self.log("Open request result stayed on screen; it could not be sent back to the voice session")
            }
        }
    }

    private func noteOpenAccepted(_ job: GatewayJob) {
        awaitingOpenID = false
        guard !job.isTerminal else { return }
        guard job.command == nil || job.command == OpenRequest.command else { return }
        runningOpenJobID = job.id
        openRequestLive = true
        OpenJobStore.save(job.id)
    }

    /// One spoken stop. Calls the open-request cancel once, then leaves the microphone capturing.
    private func dispatchStop(callID: String) {
        guard handledToolCalls.insert(callID).inserted else { return }
        let generationAtCall = generation
        openWatch?.cancel()
        openWatch = nil
        let gateway = activeGateway
        let jobID = runningOpenJobID ?? OpenJobStore.load()
        let waitForID = jobID == nil && awaitingOpenID
        if jobID != nil {
            runningOpenJobID = nil
        }
        log(jobID == nil && !waitForID
            ? "Spoken stop with nothing running; microphone stays open"
            : "Spoken stop accepted once; microphone stays open")
        Task { [weak self] in
            guard let self else { return }
            var resolvedID = jobID
            if waitForID {
                for _ in 0..<50 {
                    if self.runningOpenJobID != nil || !self.awaitingOpenID { break }
                    try? await Task.sleep(for: .milliseconds(20))
                }
                resolvedID = self.runningOpenJobID
                self.runningOpenJobID = nil
            }
            let outcome = await self.performStop(gateway: gateway, jobID: resolvedID)
            guard self.generation == generationAtCall else { return }
            if outcome.restore, let resolvedID, self.openRequestLive {
                self.runningOpenJobID = resolvedID
                OpenJobStore.save(resolvedID)
            } else if outcome.clearStored {
                OpenJobStore.clear()
                self.openRequestLive = false
            }
            if outcome.announce {
                self.openStopAnnounced = true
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
    ) async -> (line: String, logLine: String, response: [String: Any], announce: Bool, restore: Bool, clearStored: Bool) {
        guard let jobID else {
            return (
                OpenStop.idleLine,
                "Spoken stop with no open request",
                ["status": "idle", "summary": OpenStop.idleLine],
                false,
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
                true,
                false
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
                    false,
                    true
                )
            }
            return (
                OpenStop.idleLine,
                "Spoken stop left the existing result alone status=\(job.status)",
                ["status": "idle", "summary": OpenStop.idleLine],
                false,
                false,
                true
            )
        } catch {
            let line = "I can't reach your Mac right now."
            return (
                line,
                "Spoken stop failed before the job changed",
                ["status": "failed", "error": line],
                false,
                true,
                false
            )
        }
    }

    /// Shows every new worker line at once. Speaks at most one line per interval, never the same line twice,
    /// and nothing before the first worker line, so the started line stands until the Mac says more.
    private func reportOpenProgress(_ progress: GatewayProgress, callID: String, generationAtCall: UUID) async {
        guard !openStopAnnounced else { return }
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
            if folded.contains("not named") {
                return "The Mac will not send until the test contact is named."
            }
            if folded.contains("does not match") {
                return "That recipient is not the named test contact. Nothing was sent."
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

    /// A new Start reads the open request the phone already has. It does not submit the words.
    private func adoptRememberedOpenJob(_ gateway: GatewayEndpoint) async {
        guard let id = OpenJobStore.load() else { return }
        do {
            let job = try await gateway.readJob(id: id)
            if let command = job.command, command != OpenRequest.command {
                OpenJobStore.clear()
                log("Stored job was not an open request; it was left alone")
                return
            }
            if job.isTerminal {
                OpenJobStore.clear()
                log("Open request already finished status=\(job.status) executionCount=\(job.executionCount); it was not started again")
                return
            }
            runningOpenJobID = job.id
            openRequestLive = true
            jobLine = describeOpen(job)
            log("Open request resumed status=\(job.status) executionCount=\(job.executionCount)")
            watchRememberedOpenJob(gateway: gateway, id: job.id)
        } catch GatewayError.unreachable {
            runningOpenJobID = id
            openRequestLive = true
            jobLine = OpenResume.uncheckedLine
            log("Open request kept its job id; the next check reads that job")
            watchRememberedOpenJob(gateway: gateway, id: id)
        } catch {
            OpenJobStore.clear()
            log("Open request id was not on the Mac; it was not started again")
        }
    }

    /// Later checks read the same id. They do not submit the words.
    private func watchRememberedOpenJob(gateway: GatewayEndpoint, id: String) {
        openWatch?.cancel()
        let generationAtWatch = generation
        openWatch = Task { [weak self] in
            guard let self else { return }
            let deadline = ContinuousClock.now.advanced(by: .seconds(180))
            var latest: GatewayJob?
            while self.generation == generationAtWatch, !Task.isCancelled, ContinuousClock.now < deadline {
                do {
                    let job = try await gateway.readJob(id: id)
                    if Task.isCancelled || self.generation != generationAtWatch { return }
                    latest = job
                    if let command = job.command, command != OpenRequest.command {
                        OpenJobStore.clear()
                        if self.runningOpenJobID == id {
                            self.runningOpenJobID = nil
                            self.openRequestLive = false
                        }
                        return
                    }
                    if job.isTerminal {
                        self.finishRememberedJob(job, generationAtWatch: generationAtWatch)
                        return
                    }
                    self.runningOpenJobID = job.id
                    self.openRequestLive = true
                    OpenJobStore.save(job.id)
                    if !self.openStopAnnounced {
                        self.jobLine = self.describeOpen(job)
                    }
                } catch GatewayError.unreachable {
                    if Task.isCancelled || self.generation != generationAtWatch { return }
                    self.runningOpenJobID = id
                    self.openRequestLive = true
                    if !self.openStopAnnounced, self.jobLine.isEmpty {
                        self.jobLine = OpenResume.uncheckedLine
                    }
                } catch {
                    if Task.isCancelled || self.generation != generationAtWatch { return }
                    if OpenJobStore.load() == id { OpenJobStore.clear() }
                    if self.runningOpenJobID == id {
                        self.runningOpenJobID = nil
                        self.openRequestLive = false
                    }
                    return
                }
                try? await Task.sleep(for: .milliseconds(200))
            }
            if let latest, !latest.isTerminal {
                self.finishRememberedJob(latest, generationAtWatch: generationAtWatch)
            }
        }
    }

    private func finishRememberedJob(_ job: GatewayJob, generationAtWatch: UUID) {
        guard generation == generationAtWatch else { return }
        guard OpenJobStore.load() == job.id || runningOpenJobID == job.id else { return }
        if job.isTerminal {
            OpenJobStore.clear()
            if runningOpenJobID == job.id { runningOpenJobID = nil }
            openRequestLive = false
            if !openStopAnnounced {
                jobLine = describeOpen(job)
            }
            log("Open request status=\(job.status) executionCount=\(job.executionCount)")
            return
        }
        OpenJobStore.save(job.id)
        runningOpenJobID = job.id
        openRequestLive = true
        if !openStopAnnounced {
            jobLine = describeOpen(job)
        }
    }

    /// Returns true when this call kept the same job and did not submit the words.
    private func answerWithSameOpenJob(
        callID: String,
        gateway: GatewayEndpoint?,
        jobID: String,
        generationAtCall: UUID
    ) async -> Bool {
        guard let gateway else {
            runningOpenJobID = jobID
            openRequestLive = true
            jobLine = OpenResume.uncheckedLine
            log("Open request kept its job id; gateway was not configured")
            await sendOpenRead(callID: callID, generationAtCall: generationAtCall, response: [
                "status": "running",
                "summary": OpenResume.uncheckedLine,
            ])
            return true
        }
        do {
            let job = try await gateway.readJob(id: jobID)
            guard generation == generationAtCall else { return true }
            if let command = job.command, command != OpenRequest.command {
                OpenJobStore.clear()
                if runningOpenJobID == jobID {
                    runningOpenJobID = nil
                    openRequestLive = false
                }
                return false
            }
            if job.isTerminal {
                OpenJobStore.clear()
                if runningOpenJobID == job.id {
                    runningOpenJobID = nil
                    openRequestLive = false
                }
                log("Open request already finished status=\(job.status) executionCount=\(job.executionCount); it was not started again")
                return false
            }
            runningOpenJobID = job.id
            openRequestLive = true
            OpenJobStore.save(job.id)
            let line = describeOpen(job)
            jobLine = line
            log("Open request read status=\(job.status) executionCount=\(job.executionCount)")
            var response = toolPayload(job)
            response["summary"] = line
            await sendOpenRead(callID: callID, generationAtCall: generationAtCall, response: response)
            return true
        } catch GatewayError.unreachable {
            guard generation == generationAtCall else { return true }
            runningOpenJobID = jobID
            openRequestLive = true
            OpenJobStore.save(jobID)
            jobLine = OpenResume.uncheckedLine
            log("Open request kept its job id; the next check reads that job")
            await sendOpenRead(callID: callID, generationAtCall: generationAtCall, response: [
                "status": "running",
                "summary": OpenResume.uncheckedLine,
            ])
            return true
        } catch {
            guard generation == generationAtCall else { return true }
            OpenJobStore.clear()
            if runningOpenJobID == jobID {
                runningOpenJobID = nil
                openRequestLive = false
            }
            log("Open request id was not on the Mac; it was not started again")
            return false
        }
    }

    private func sendOpenRead(callID: String, generationAtCall: UUID, response: [String: Any]) async {
        guard generation == generationAtCall, active, let sender else { return }
        do {
            try await sender.send([
                "toolResponse": [
                    "functionResponses": [[
                        "id": callID,
                        "name": OpenRequest.functionName,
                        "response": response,
                        "willContinue": false,
                        "scheduling": "WHEN_IDLE",
                    ]],
                ],
            ])
        } catch {
            log("Open request status stayed on screen; it could not be sent back to the voice session")
        }
    }

    private func performOpen(
        gateway: GatewayEndpoint?,
        requestKey: String,
        text: String,
        onAccepted: @escaping (GatewayJob) async -> Void,
        onProgress: @escaping (GatewayProgress) async -> Void
    ) async -> (line: String, logLine: String, response: [String: Any], keepJobID: String?, clearStored: Bool) {
        guard let gateway else {
            let kept = OpenJobStore.load()
            if let kept {
                return (
                    OpenResume.uncheckedLine,
                    "Open request kept its job id; gateway was not configured",
                    ["status": "running", "summary": OpenResume.uncheckedLine],
                    kept,
                    false
                )
            }
            return (
                "I can't reach your Mac right now. No file path.",
                "Open request skipped; gateway was not configured",
                ["status": "unavailable", "error": "Mac gateway is not configured"],
                nil,
                false
            )
        }
        do {
            let job = try await gateway.runOpen(
                requestKey: requestKey,
                text: text,
                onAccepted: onAccepted,
                onProgress: onProgress
            )
            let line = describeOpen(job)
            var response = toolPayload(job)
            if job.status != "cancelled", let preview = previewPath(job) {
                response["previewPath"] = preview
            }
            if let progress = job.progress {
                response["progress"] = progress.payload
            }
            response["summary"] = line
            if job.isTerminal {
                return (line, "Open request status=\(job.status) executionCount=\(job.executionCount)", response, nil, true)
            }
            return (line, "Open request status=\(job.status) executionCount=\(job.executionCount)", response, job.id, false)
        } catch let error as GatewayError {
            if let kept = OpenJobStore.load() {
                if case .unauthorized = error {
                    let line = "The Mac refused the gateway bearer. No file path."
                    return (line, "Open request kept its job id; the bearer was rejected", ["status": "failed", "error": line], kept, false)
                }
                return (
                    OpenResume.uncheckedLine,
                    "Open request kept its job id after a lost connection",
                    ["status": "running", "summary": OpenResume.uncheckedLine],
                    kept,
                    false
                )
            }
            let line: String
            switch error {
            case .unreachable:
                line = "I can't reach your Mac right now. No file path."
            case .unauthorized:
                line = "The Mac refused the gateway bearer. No file path."
            default:
                line = "The request failed. No file path."
            }
            return (line, "Open request failed without a job result", ["status": "failed", "error": line], nil, false)
        } catch {
            if let kept = OpenJobStore.load() {
                return (
                    OpenResume.uncheckedLine,
                    "Open request kept its job id after a lost connection",
                    ["status": "running", "summary": OpenResume.uncheckedLine],
                    kept,
                    false
                )
            }
            let line = "The request failed. No file path."
            return (line, "Open request failed without a job result", ["status": "failed", "error": line], nil, false)
        }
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
                return "The file is on this Mac at \(preview). Ran \(job.executionCount) time."
            }
            return "The request finished without a local file."
        case "failed":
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
