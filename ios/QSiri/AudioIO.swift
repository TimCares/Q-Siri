import AVFoundation

struct MicPacket: Sendable {
    let data: Data
    let capturedAt: TimeInterval
    let voiced: Bool
    let rms: Float
}

// The input tap owns its converter; the main actor owns engine lifecycle/playback.
// AsyncStream bounds network backpressure instead of queuing unbounded send Tasks.
@MainActor
final class AudioIO {
    private let engine = AVAudioEngine()
    private let player = AVAudioPlayerNode()
    private var tapped = false
    private var queuedSeconds = 0.0
    private var captureFormat: AVAudioFormat?
    private var captureRoute = ""
    static let playbackLimitSeconds = 20.0
    private var playbackGeneration = UUID()
    private let output = AVAudioFormat(commonFormat: .pcmFormatFloat32,
                                      sampleRate: 24_000, channels: 1, interleaved: false)!
    private var configurationObserver: NSObjectProtocol?
    /// Called on the main actor when the engine's hardware formats change under it.
    var onConfigurationChange: (() -> Void)?

    init() {
        configurationObserver = NotificationCenter.default.addObserver(
            forName: .AVAudioEngineConfigurationChange, object: engine, queue: .main
        ) { [weak self] _ in
            Task { @MainActor in self?.onConfigurationChange?() }
        }
    }

    var route: String {
        let s = AVAudioSession.sharedInstance()
        return "in: \(s.currentRoute.inputs.map(\.portName).joined(separator: ", ")) → out: \(s.currentRoute.outputs.map(\.portName).joined(separator: ", "))"
    }

    var isRunning: Bool { engine.isRunning }
    var bufferedSeconds: Double { queuedSeconds }

    var formatDescription: String {
        let format = engine.inputNode.outputFormat(forBus: 0)
        return "capture=\(Int(format.sampleRate))Hz/\(format.channelCount)ch → PCM16/16000Hz/1ch; playback=24000Hz; engine=\(engine.isRunning) player=\(player.isPlaying)"
    }

    var hardwareDescription: String {
        let session = AVAudioSession.sharedInstance()
        let port = session.currentRoute.inputs.first?.portType.rawValue ?? "none"
        let hardware = engine.inputNode.inputFormat(forBus: 0)
        return "hardware=\(Int(session.sampleRate))Hz input=\(port) inputNode=\(Int(hardware.sampleRate))Hz/\(hardware.channelCount)ch io=\(Int(session.ioBufferDuration * 1000))ms"
    }

    /// Bluetooth HFP can switch the hardware rate after the tap and converter were built.
    /// The engine may keep running at the old rate, so capture turns to noise the model
    /// cannot hear. Nil while the tap still matches the hardware.
    var captureMismatch: String? {
        guard tapped, let captureFormat, engine.isRunning else { return nil }
        let current = engine.inputNode.outputFormat(forBus: 0)
        if current.sampleRate != captureFormat.sampleRate || current.channelCount != captureFormat.channelCount {
            return "capture \(Int(captureFormat.sampleRate))Hz/\(captureFormat.channelCount)ch, input now \(Int(current.sampleRate))Hz/\(current.channelCount)ch"
        }
        let hardware = AVAudioSession.sharedInstance().sampleRate
        if hardware > 0, abs(hardware - captureFormat.sampleRate) > 1 {
            return "capture \(Int(captureFormat.sampleRate))Hz, hardware \(Int(hardware))Hz"
        }
        return nil
    }

    /// True once the input node reports the same rate as the active hardware.
    var inputMatchesHardware: Bool {
        let hardware = AVAudioSession.sharedInstance().sampleRate
        let input = engine.inputNode.outputFormat(forBus: 0)
        return hardware > 0 && input.sampleRate > 0 && abs(hardware - input.sampleRate) <= 1
    }

    /// Activating before the Live socket opens lets AirPods finish switching to the
    /// headset microphone while the token and setup are still in flight.
    func prepareSession() throws {
        try activateSession()
    }

    func start(onDrop: @escaping @Sendable () -> Void) throws -> AsyncStream<MicPacket> {
        try activateSession()
        try engine.inputNode.setVoiceProcessingEnabled(true)
        engine.attach(player)
        engine.connect(player, to: engine.mainMixerNode, format: output)
        let source = engine.inputNode.outputFormat(forBus: 0)
        guard source.sampleRate > 0, source.channelCount > 0,
              let target = AVAudioFormat(commonFormat: .pcmFormatFloat32,
                                         sampleRate: 16_000, channels: 1, interleaved: false),
              let converter = AVAudioConverter(from: source, to: target) else {
            throw AudioFailure.invalidFormat
        }
        let (stream, continuation) = AsyncStream<MicPacket>.makeStream(bufferingPolicy: .bufferingNewest(8))
        engine.inputNode.installTap(onBus: 0, bufferSize: 1024, format: source) { buffer, _ in
            let capacity = AVAudioFrameCount(ceil(Double(buffer.frameLength) * 16_000 / source.sampleRate)) + 32
            guard let converted = AVAudioPCMBuffer(pcmFormat: target, frameCapacity: capacity) else { return }
            var supplied = false
            var error: NSError?
            converter.convert(to: converted, error: &error) { _, state in
                if supplied { state.pointee = .noDataNow; return nil }
                supplied = true
                state.pointee = .haveData
                return buffer
            }
            guard error == nil else { onDrop(); return }
            guard let samples = converted.floatChannelData?[0], converted.frameLength > 0 else { return }
            var pcm = Data(capacity: Int(converted.frameLength) * 2)
            var energy: Float = 0
            for i in 0..<Int(converted.frameLength) {
                let value = max(-1, min(1, samples[i]))
                energy += value * value
                var sample = Int16(value * 32767).littleEndian
                withUnsafeBytes(of: &sample) { pcm.append(contentsOf: $0) }
            }
            let rms = sqrt(energy / Float(converted.frameLength))
            let packet = MicPacket(data: pcm, capturedAt: ProcessInfo.processInfo.systemUptime,
                                   voiced: rms > 0.015, rms: rms)
            if case .dropped = continuation.yield(packet) { onDrop() }
        }
        captureFormat = source
        captureRoute = route
        tapped = true
        try startEngineAndPlayer()
        return stream
    }

    // A startup hardware negotiation can stop the graph after start() returns.
    // Retry only before any upload/playback and only with the same tap format;
    // format changes require a fresh session/converter. Route label may change
    // during Bluetooth HFP settle while the tap format stays identical.
    // AVAudioEngineConfigurationChange leaves nodes attached but output edges
    // stale — reconnect the player before restarting or buffers queue silently.
    func restartInitialGraph(allowRouteLabelChange: Bool = false) throws {
        guard tapped, let captureFormat,
              engine.inputNode.outputFormat(forBus: 0).isEqual(captureFormat),
              queuedSeconds == 0 else { throw AudioFailure.engineNotRunning }
        if !allowRouteLabelChange, route != captureRoute { throw AudioFailure.engineNotRunning }
        captureRoute = route
        try rebuildPlaybackPath()
    }

    // Completion uses device playback timing; subtracting the first chunk duration
    // estimates its onset. Bluetooth/output buffering and local VAD remain uncertainty.
    // Returns true when the player→mixer path was rebuilt before scheduling.
    // forceRebuild: after AirPods HFP settle, isPlaying can stay true with a stale
    // mixer edge — callers force one reconnect before the first audible chunk.
    @discardableResult
    func play(_ data: Data, forceRebuild: Bool = false,
              firstPlayed: @escaping @MainActor (TimeInterval) -> Void) throws -> Bool {
        guard data.count % 2 == 0, !data.isEmpty, data.count <= 480_000 else { throw AudioFailure.invalidFormat }
        let frames = data.count / 2
        let duration = Double(frames) / 24_000
        guard queuedSeconds + duration <= Self.playbackLimitSeconds else { throw AudioFailure.playbackOverflow }
        guard let buffer = AVAudioPCMBuffer(pcmFormat: output, frameCapacity: AVAudioFrameCount(frames)),
              let samples = buffer.floatChannelData?[0] else { throw AudioFailure.invalidFormat }
        buffer.frameLength = AVAudioFrameCount(frames)
        data.withUnsafeBytes { (raw: UnsafeRawBufferPointer) in
            for i in 0..<frames {
                let bits = UInt16(raw[i * 2]) | UInt16(raw[i * 2 + 1]) << 8
                samples[i] = Float(Int16(bitPattern: bits)) / 32768
            }
        }
        // After HFP settle, the engine can report running while the player is idle
        // or disconnected — repair before scheduling or audio stacks up unheard.
        var repaired = false
        if forceRebuild || !engine.isRunning || !player.isPlaying {
            try rebuildPlaybackPath()
            repaired = true
        }
        queuedSeconds += duration
        let generation = playbackGeneration
        player.scheduleBuffer(buffer, completionCallbackType: .dataPlayedBack) { [weak self] _ in
            let onset = ProcessInfo.processInfo.systemUptime - duration
            Task { @MainActor [weak self] in
                guard let self, self.playbackGeneration == generation else { return }
                self.queuedSeconds = max(0, self.queuedSeconds - duration)
                firstPlayed(onset)
            }
        }
        if !player.isPlaying { player.play() }
        return repaired
    }

    private func activateSession() throws {
        let session = AVAudioSession.sharedInstance()
        try session.setCategory(.playAndRecord, mode: .voiceChat,
                                options: [.defaultToSpeaker, .allowBluetoothHFP])
        try session.setPreferredIOBufferDuration(0.02)
        try session.setActive(true)
    }

    private func rebuildPlaybackPath() throws {
        // Drop any buffers that never reached the device; completions are ignored
        // via the new generation so queuedSeconds cannot drift above real audio.
        playbackGeneration = UUID()
        queuedSeconds = 0
        if player.isPlaying { player.stop() }
        player.reset()
        if engine.isRunning { engine.stop() }
        try activateSession()
        if engine.attachedNodes.contains(player) {
            engine.disconnectNodeOutput(player)
            engine.connect(player, to: engine.mainMixerNode, format: output)
        } else {
            engine.attach(player)
            engine.connect(player, to: engine.mainMixerNode, format: output)
        }
        try startEngineAndPlayer()
    }

    private func startEngineAndPlayer() throws {
        engine.prepare()
        try engine.start()
        player.play()
        guard engine.isRunning, player.isPlaying else { throw AudioFailure.engineNotRunning }
    }

    func interrupt() {
        playbackGeneration = UUID()
        player.stop()
        queuedSeconds = 0
        player.play()
    }

    // AirPods disconnect / speaker switch mid-session changes ports and often
    // capture sample rate. Rebuild tap+converter+playback while keeping the
    // AVAudioSession active so the Live WebSocket can continue.
    func migrateToCurrentRoute(onDrop: @escaping @Sendable () -> Void) throws -> AsyncStream<MicPacket> {
        playbackGeneration = UUID()
        queuedSeconds = 0
        if tapped { engine.inputNode.removeTap(onBus: 0); tapped = false }
        if player.isPlaying { player.stop() }
        player.reset()
        if engine.isRunning { engine.stop() }
        if engine.attachedNodes.contains(player) { engine.detach(player) }
        captureFormat = nil
        captureRoute = ""
        return try start(onDrop: onDrop)
    }

    func stop() {
        playbackGeneration = UUID()
        if tapped { engine.inputNode.removeTap(onBus: 0); tapped = false }
        player.stop()
        engine.stop()
        if engine.attachedNodes.contains(player) { engine.detach(player) }
        queuedSeconds = 0
        captureFormat = nil
        captureRoute = ""
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }

    enum AudioFailure: Error { case invalidFormat, playbackOverflow, engineNotRunning }
}
