import Foundation
import AVFoundation
import Combine
import UIKit

@MainActor
final class VoiceSession: ObservableObject {
    @Published var status = "Idle"
    @Published var route = "No active route"
    @Published var active = false
    @Published var token = ""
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
    private var forcedPlaybackRebuildDone = false
    private var settlingAudio = false
    private var recoveringRoute = false
    private var capturedPackets = 0
    private var uploadedBytes = 0
    private var receivedMessages = 0
    private var receivedAudioBytes = 0
    private var playedChunks = 0
    private var peakRMS: Float = 0
    #if targetEnvironment(simulator)
    let runtimeLabel = "Simulator — microphone comes from your Mac. Use a physical iPhone for device tests."
    #else
    let runtimeLabel = ProcessInfo.processInfo.isiOSAppOnMac
        ? "iOS app running on Mac — use a physical iPhone for device tests."
        : "Physical iOS device runtime"
    #endif

    init() {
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
                        if self.recoveringRoute {
                            self.log("Route still settling after recovery: \(currentRoute)")
                            return
                        }
                        self.recoverMidSessionRouteChange(id: self.generation)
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

    func start() {
        guard !active else { return }
        // Permanent API keys are intentionally unsupported in the client.
        token = token.trimmingCharacters(in: .whitespacesAndNewlines)
        guard token.hasPrefix("auth_tokens/") else {
            token = ""
            status = "Session token needed. Run the Mac helper, then paste its copied token here."
            log("Start blocked: missing or invalid session token; no connection attempted")
            return
        }
        guard !model.isEmpty else { status = "Enter a Live model"; return }
        let credential = token
        token = ""
        logs.removeAll(keepingCapacity: true)
        active = true
        status = "Requesting microphone permission"
        generation = UUID()
        let id = generation
        receiveTask = Task { [weak self] in
            guard let self else { return }
            let allowed = await AVAudioApplication.requestRecordPermission()
            guard self.active, self.generation == id else { return }
            guard allowed else { self.stop("Microphone permission denied. Enable it in Settings."); return }
            self.connect(credential: credential, id: id)
        }
    }

    private func connect(credential: String, id: UUID) {
        status = "Connecting"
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
                try await self.send(["setup": ["model": "models/\(self.model)",
                                               "generationConfig": ["responseModalities": ["AUDIO"]]]], over: ws)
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
            beginMicUpload(stream: stream, id: id, ws: ws)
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
                // One reconnect after a startup graph restart; repeating while
                // playedChunks==0 cleared each buffer and delayed the first reply.
                let forceRebuild = retriedInitialGraph && !forcedPlaybackRebuildDone
                let repaired = try audio.play(data, forceRebuild: forceRebuild) { [weak self] onset in
                    guard let self, self.active, self.generation == id else { return }
                    self.playedChunks += 1
                    guard first else { return }
                    if let end, onset >= end {
                        self.log("Turn \(turnNumber): local EOS → playback estimate \(Int((onset - end) * 1000)) ms")
                    } else { self.log("Turn \(turnNumber): no reliable local speech endpoint") }
                }
                if repaired {
                    forcedPlaybackRebuildDone = true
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

    private func beginMicUpload(stream: AsyncStream<MicPacket>, id: UUID, ws: URLSessionWebSocketTask) {
        sendTask?.cancel()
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
                    try await self.send(["realtimeInput": ["audio": ["mimeType": "audio/pcm;rate=16000",
                                                                  "data": packet.data.base64EncodedString()]]], over: ws)
                    self.uploadedBytes += packet.data.count
                    if self.capturedPackets == 1 {
                        self.settlingAudio = false
                        self.status = "Live — listening and speaking"
                        self.log("First microphone packet uploaded")
                    }
                }
            } catch {
                if self.active, self.generation == id { self.stop("Audio upload failed") }
            }
        }
    }

    // Keep the Live socket; rebuild local I/O when ports/sample rate change
    // (AirPods out → built-in, or the reverse).
    private func recoverMidSessionRouteChange(id: UUID) {
        guard active, ready, generation == id, let ws = socket, !recoveringRoute else { return }
        recoveringRoute = true
        log("Route changed mid-session: \(audio.route) — rebuilding capture/playback")
        status = "Live — recovering audio route"
        do {
            let stream = try audio.migrateToCurrentRoute { [weak self] in
                Task { @MainActor in
                    guard let self, self.active, self.generation == id else { return }
                    self.stop("Microphone conversion or send backlog failed after route change.")
                }
            }
            route = audio.route
            forcedPlaybackRebuildDone = false
            retriedInitialGraph = true
            awaitingFirstAudio = true
            recoveringRoute = false
            log("Audio path recovered after route change; \(route)")
            log(audio.formatDescription)
            status = "Live — listening and speaking"
            beginMicUpload(stream: stream, id: id, ws: ws)
        } catch {
            recoveringRoute = false
            stop("Route change recovery failed. Restart with a fresh token.")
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

    private func send(_ object: [String: Any], over ws: URLSessionWebSocketTask) async throws {
        let data = try JSONSerialization.data(withJSONObject: object)
        try await ws.send(.string(String(decoding: data, as: UTF8.self)))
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
        socket?.cancel(with: .normalClosure, reason: nil); socket = nil
        connection?.invalidateAndCancel(); connection = nil
        audio.stop()
        speechEnd = nil; lastVoice = nil; awaitingFirstAudio = true; turn = 0
        retriedInitialGraph = false
        forcedPlaybackRebuildDone = false
        settlingAudio = false
        recoveringRoute = false
        capturedPackets = 0; uploadedBytes = 0; receivedMessages = 0
        receivedAudioBytes = 0; playedChunks = 0; peakRMS = 0
        status = reason
        log(reason)
    }
}
