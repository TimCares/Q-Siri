import SwiftUI

@main
struct QSiriApp: App {
    @StateObject private var session = VoiceSession()
    var body: some Scene {
        WindowGroup {
            InstrumentScreen(session: session, demo: ScreenModel.launchDemo)
        }
    }
}

struct DebugFormView: View {
    @ObservedObject var session: VoiceSession
    @Environment(\.dismiss) var dismiss

    var body: some View {
        NavigationView {
            Form {
                Section("Q-Siri voice prototype") {
                    Text(session.runtimeLabel).font(.caption)
                    Text(session.status)
                    if !session.jobLine.isEmpty { Text(session.jobLine) }
                    Text(session.route).font(.caption)
                    TextField("Live model", text: $session.model)
                        .textInputAutocapitalization(.never).autocorrectionDisabled()
                        .disabled(session.active)
                    TextField("Mac gateway URL", text: $session.gatewayURL)
                        .textInputAutocapitalization(.never).autocorrectionDisabled()
                        .keyboardType(.URL)
                        .disabled(session.active)
                    SecureField("Gateway bearer", text: $session.gatewayToken)
                        .textInputAutocapitalization(.never).autocorrectionDisabled()
                        .disabled(session.active)
                    SecureField("Fallback session token", text: $session.token)
                        .textInputAutocapitalization(.never).autocorrectionDisabled()
                        .disabled(session.active)
                    Text("Enter the Mac gateway URL and bearer, leave the fallback token empty, and tap Start. Say “Ping the Mac.” To send an iMessage, name the person and what the message is for, wait for a short confirmation, and say yes. The voice writes the message. If nobody matches, or more than one person matches, nothing is sent.")
                        .font(.caption)
                    Button(session.active ? "Stop" : "Start") {
                        if session.active { session.stop("Stopped by user") }
                        else { session.start() }
                    }
                }
                .onChange(of: session.gatewayURL) { _, _ in session.saveGatewaySettings() }
                .onChange(of: session.gatewayToken) { _, _ in session.saveGatewaySettings() }
                Section("Diagnostics — no conversation content") {
                    Text("Latency is an estimate from local speech detection to device playback; it is not an acoustic measurement.")
                        .font(.caption)
                    ShareLink("Share diagnostics", item: session.logs.joined(separator: "\n"))
                    ForEach(Array(session.logs.enumerated()), id: \.offset) { _, line in
                        Text(line).font(.system(.caption, design: .monospaced))
                    }
                }
            }
            .navigationTitle("Diagnostics")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .navigationBarTrailing) {
                    Button("Done") {
                        dismiss()
                    }
                }
            }
        }
    }
}

enum Theme {
    static let voidWhite = Color(red: 250/255, green: 250/255, blue: 250/255)
    static let brutalistBlack = Color(red: 15/255, green: 15/255, blue: 15/255)
    static let schematicRed = Color(red: 255/255, green: 42/255, blue: 42/255)
    static let margin: CGFloat = 20
}

/// What the main screen shows, derived from the session's published text. Display only.
struct ScreenModel: Equatable {
    enum Phase { case idle, connecting, listening, speaking, stopped, couldNotStart }
    enum JobState { case running, failed, stopped, finished }
    struct Job: Equatable {
        var state: JobState
        var line: String
        /// 0...1, only when the Mac's progress line gave a percent.
        var progress: Double?
        /// "step 2 of 4" from the Mac's progress line.
        var step: Int?
        var steps: Int?
    }

    var phase: Phase
    var detail: String?
    var job: Job?
    /// Open requests still running on the Mac besides the one the job line describes.
    var otherRunning = 0

    var isActive: Bool { phase == .connecting || phase == .listening || phase == .speaking }

    var headline: String {
        switch phase {
        case .idle: return "Ready"
        case .connecting: return "Connecting"
        case .listening: return "Listening"
        case .speaking: return "Speaking"
        case .stopped: return "Stopped"
        case .couldNotStart: return "Couldn't start"
        }
    }

    var detailIsAlert: Bool { phase == .stopped || phase == .couldNotStart }

    init(phase: Phase, detail: String? = nil, job: Job? = nil) {
        self.phase = phase
        self.detail = detail
        self.job = job
    }

    init(status: String, active: Bool, jobLine: String, speaking: Bool, openRunning: Int = 0) {
        if active {
            if status.hasPrefix("Connecting") {
                phase = .connecting
            } else if status.hasPrefix("Starting audio") {
                phase = .connecting
                detail = "Waiting for the microphone."
            } else {
                phase = speaking ? .speaking : .listening
            }
        } else if status == "Ready when you are." {
            phase = .idle
            detail = status
        } else if status.hasPrefix("Couldn't start") || status == "Enter a Live model" {
            phase = .couldNotStart
            detail = status
        } else {
            phase = .stopped
            detail = status == "Stopped by user" ? nil : status
        }
        if !jobLine.isEmpty {
            var job = Job(state: Self.classify(jobLine), line: jobLine)
            if job.state == .running {
                if let match = jobLine.firstMatch(of: #/(\d+(?:\.\d+)?) percent/#), let value = Double(match.1) {
                    job.progress = min(max(value / 100, 0), 1)
                }
                if let match = jobLine.firstMatch(of: #/step (\d+) of (\d+)/#), let step = Int(match.1), let steps = Int(match.2), steps > 0 {
                    job.step = min(step, steps)
                    job.steps = steps
                }
            }
            self.job = job
        }
        otherRunning = max(0, openRunning - (job?.state == .running ? 1 : 0))
    }

    private static func classify(_ line: String) -> JobState {
        if line.hasPrefix("Working on that") || line.hasPrefix("Still running") || line == OpenResume.uncheckedLine {
            return .running
        }
        let lower = line.lowercased()
        if ["failed", "interrupted", "rejected", "refused", "unreachable", "couldn't", "could not", "did not create"].contains(where: lower.contains) {
            return .failed
        }
        if line == OpenStop.stoppedLine || lower.contains("cancelled") || lower.contains("was stopped") {
            return .stopped
        }
        return .finished
    }
}

#if DEBUG
extension ScreenModel {
    /// Pass `-layoutDemo <name>` at launch to show one state without a gateway. Simulator screenshots only.
    static var launchDemo: ScreenModel? {
        let args = CommandLine.arguments
        guard let i = args.firstIndex(of: "-layoutDemo"), i + 1 < args.count else { return nil }
        return samples[args[i + 1]]
    }

    static let samples: [String: ScreenModel] = [
        "idle": ScreenModel(status: "Ready when you are.", active: false, jobLine: "", speaking: false),
        "connecting": ScreenModel(status: "Connecting…", active: true, jobLine: "", speaking: false),
        "listening": ScreenModel(status: "Listening.", active: true, jobLine: "", speaking: false),
        "speaking": ScreenModel(status: "Listening.", active: true, jobLine: "", speaking: true),
        "job-running": ScreenModel(status: "Listening — Working on that.", active: true,
                                   jobLine: "Still running: Writing the landing page, step 2 of 4, 40 percent.", speaking: false,
                                   openRunning: 1),
        "job-running-two": ScreenModel(status: "Listening.", active: true,
                                       jobLine: "Still running: Writing the landing page, step 2 of 4, 40 percent.", speaking: false,
                                       openRunning: 2),
        "two-jobs": ScreenModel(status: "Listening.", active: true,
                                jobLine: "The file is on this Mac at ~/Sites/q-siri/index.html. Ran 1 time.", speaking: false,
                                openRunning: 1),
        "job-failed": ScreenModel(status: "Listening.", active: true,
                                  jobLine: "The request failed. No file path.", speaking: false),
        "stopped": ScreenModel(status: "Stopped by user", active: false,
                               jobLine: "Berlin: 10°C, Patchy rain nearby, wind 13 km/h, humidity 95%.", speaking: false),
        "stopped-error": ScreenModel(status: "Setup timed out. Check Live access and mint a fresh token.", active: false,
                                     jobLine: "", speaking: false),
    ]
}
#else
extension ScreenModel {
    static let launchDemo: ScreenModel? = nil
}
#endif

struct InstrumentScreen: View {
    @ObservedObject var session: VoiceSession
    var demo: ScreenModel? = nil
    @State private var isSettingsPresented = false
    @State private var entered = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private var live: Bool { demo?.isActive ?? session.active }

    var body: some View {
        ZStack {
            Theme.voidWhite.ignoresSafeArea()
            GridBackground(color: Theme.brutalistBlack.opacity(0.1)).ignoresSafeArea()

            // Speaking is read from the playback queue, so the timeline also runs the state while live.
            TimelineView(.animation(minimumInterval: 1.0 / 30, paused: !live)) { context in
                let model = demo ?? ScreenModel(status: session.status, active: session.active,
                                                jobLine: session.jobLine, speaking: session.isPlayingReply,
                                                openRunning: session.runningOpenRequestCount)
                content(model, time: context.date.timeIntervalSinceReferenceDate)
            }
        }
        .dynamicTypeSize(...DynamicTypeSize.accessibility1)
        .onAppear {
            if reduceMotion { entered = true }
            else { withAnimation(.easeOut(duration: 0.6)) { entered = true } }
        }
        .sheet(isPresented: $isSettingsPresented) {
            DebugFormView(session: session)
        }
    }

    private func content(_ model: ScreenModel, time: TimeInterval) -> some View {
        VStack(spacing: 0) {
            header

            OrbitalInstrument(phase: model.phase, job: model.job, otherRunning: model.otherRunning,
                              time: time, still: reduceMotion, onTap: toggle)
                .frame(maxWidth: .infinity, minHeight: 120, maxHeight: .infinity)
                .padding(.vertical, 16)
                .opacity(entered ? 1 : 0)
                .scaleEffect(entered ? 1 : 0.96)

            VStack(alignment: .leading, spacing: 16) {
                StateBlock(model: model)
                if let job = model.job { JobCard(job: job, otherRunning: model.otherRunning) }
                PrimaryControl(active: model.isActive, action: toggle)
            }
        }
        .padding(.horizontal, Theme.margin)
        .padding(.bottom, 12)
        .animation(reduceMotion ? nil : .easeInOut(duration: 0.3), value: model.job?.state)
        .animation(reduceMotion ? nil : .easeInOut(duration: 0.3), value: model.detail)
    }

    private var header: some View {
        HStack {
            Text("q-siri module")
                .font(.system(size: 14, weight: .bold))
                .textCase(.lowercase)
                .kerning(2)
                .foregroundColor(Theme.brutalistBlack)
            Spacer()
            Button {
                isSettingsPresented = true
            } label: {
                Image(systemName: "slider.horizontal.3")
                    .font(.system(size: 18, weight: .bold))
                    .foregroundColor(Theme.brutalistBlack)
                    .frame(width: 44, height: 44, alignment: .trailing)
                    .contentShape(Rectangle())
            }
            .accessibilityLabel("Settings and diagnostics")
        }
        .frame(height: 44)
    }

    private func toggle() {
        if session.active { session.stop("Stopped by user") }
        else { session.start() }
    }
}

/// Your voice at the centre; the orbit is your Mac, and every job on it is a satellite.
/// A running job circles the orbit; a finished, failed or stopped one docks at the red index at the top.
struct OrbitalInstrument: View {
    let phase: ScreenModel.Phase
    let job: ScreenModel.Job?
    let otherRunning: Int
    let time: TimeInterval
    /// Reduce Motion: every moving part holds one still frame.
    let still: Bool
    let onTap: () -> Void

    struct Satellite {
        var state: ScreenModel.JobState
        var progress: Double?
        var step: Int?
        var steps: Int?
        var angle: Double
        var primary: Bool
    }

    private static let cycle: TimeInterval = 3.2
    /// Degrees per second a running job travels round the orbit.
    private static let orbitSpeed = 24.0
    private static let dock = -Double.pi / 2

    private var live: Bool { phase == .connecting || phase == .listening || phase == .speaking }

    private var satellites: [Satellite] {
        var running: [Satellite] = []
        var docked: [Satellite] = []
        if let job {
            let satellite = Satellite(state: job.state, progress: job.progress, step: job.step, steps: job.steps, angle: Self.dock, primary: true)
            if job.state == .running { running.append(satellite) } else { docked.append(satellite) }
        }
        for _ in 0..<otherRunning {
            running.append(Satellite(state: .running, angle: 0, primary: false))
        }
        // Running jobs share the orbit evenly and start half a turn from the dock.
        let base = Self.dock + .pi + (still ? 0 : (time * Self.orbitSpeed).truncatingRemainder(dividingBy: 360) * .pi / 180)
        for index in running.indices {
            running[index].angle = base + Double(index) * 2 * .pi / Double(running.count)
        }
        return docked + running
    }

    var body: some View {
        GeometryReader { geo in
            let side = min(geo.size.width, geo.size.height)
            let center = CGPoint(x: geo.size.width / 2, y: geo.size.height / 2)
            let outer = side / 2 - 4
            let orbit = outer * 0.68
            let core = outer * 0.32
            let size = max(outer * 0.26, 36)
            let satellites = satellites

            ZStack {
                Canvas { context, _ in
                    drawBezel(&context, center: center, outer: outer)
                    drawOrbit(&context, center: center, orbit: orbit)
                    for satellite in satellites {
                        drawLink(&context, satellite, center: center, orbit: orbit, core: core, size: size)
                    }
                    drawVoice(&context, center: center, outer: outer, core: core)
                }

                Text("your mac")
                    .font(.system(size: 10, weight: .bold))
                    .kerning(1.5)
                    .foregroundColor(Theme.brutalistBlack.opacity(0.6))
                    .padding(.horizontal, 6)
                    .background(Theme.voidWhite)
                    .fixedSize()
                    .position(x: center.x, y: center.y + orbit)

                ForEach(Array(satellites.enumerated()), id: \.offset) { _, satellite in
                    JobSatellite(satellite: satellite, size: satellite.primary ? size : size * 0.62, time: time, still: still)
                        .position(point(satellite.angle, center: center, radius: orbit))
                }

                Circle()
                    .fill(live ? Theme.voidWhite : Theme.brutalistBlack)
                    .overlay(Circle().stroke(Theme.schematicRed, lineWidth: live ? 4 : 1))
                    .overlay(coreGlyph(size: core))
                    .frame(width: core, height: core)
                    .contentShape(Circle())
                    .onTapGesture(perform: onTap)
                    .position(center)
                    .animation(.spring(response: 0.3, dampingFraction: 0.6), value: live)
            }
        }
        .accessibilityHidden(true)
    }

    private func point(_ angle: Double, center: CGPoint, radius: CGFloat) -> CGPoint {
        CGPoint(x: center.x + radius * cos(angle), y: center.y + radius * sin(angle))
    }

    private func drawBezel(_ context: inout GraphicsContext, center: CGPoint, outer: CGFloat) {
        let sweep = (time * 180).truncatingRemainder(dividingBy: 360)
        for i in 0..<72 {
            let degrees = Double(i) * 5
            let major = i % 6 == 0
            let a = (degrees - 90) * .pi / 180
            let inner = outer * (major ? 0.9 : 0.95)
            var path = Path()
            path.move(to: point(a, center: center, radius: inner))
            path.addLine(to: point(a, center: center, radius: outer))
            var color = Theme.brutalistBlack.opacity(major ? 0.7 : 0.25)
            if i == 0 { color = Theme.schematicRed }
            if phase == .connecting && !still {
                let behind = (sweep - degrees + 360).truncatingRemainder(dividingBy: 360)
                if behind < 90 { color = Theme.schematicRed.opacity(1 - behind / 90) }
            }
            context.stroke(path, with: .color(color), lineWidth: major ? 1.5 : 1)
        }
    }

    private func drawOrbit(_ context: inout GraphicsContext, center: CGPoint, orbit: CGFloat) {
        let ring = Path(ellipseIn: CGRect(x: center.x - orbit, y: center.y - orbit, width: orbit * 2, height: orbit * 2))
        context.stroke(ring, with: .color(Theme.brutalistBlack.opacity(0.45)), style: StrokeStyle(lineWidth: 1, dash: [2, 5]))
    }

    /// The line from your voice to a job: a red light runs along it while the job works.
    private func drawLink(_ context: inout GraphicsContext, _ satellite: Satellite, center: CGPoint, orbit: CGFloat, core: CGFloat, size: CGFloat) {
        let radius = satellite.primary ? size / 2 : size * 0.31
        let from = point(satellite.angle, center: center, radius: core / 2 + core * 0.56)
        let to = point(satellite.angle, center: center, radius: orbit - radius - 3)
        var link = Path()
        link.move(to: from)
        link.addLine(to: to)
        switch satellite.state {
        case .failed:
            context.stroke(link, with: .color(Theme.schematicRed), lineWidth: 1.5)
        case .finished:
            context.stroke(link, with: .color(Theme.brutalistBlack.opacity(0.7)), lineWidth: 1.5)
        case .stopped:
            context.stroke(link, with: .color(Theme.brutalistBlack.opacity(0.25)), style: StrokeStyle(lineWidth: 1, dash: [3, 3]))
        case .running:
            context.stroke(link, with: .color(Theme.brutalistBlack.opacity(0.2)), lineWidth: 1)
            // A fading trail on the orbit behind the job, the way it came.
            let trailEnd = satellite.angle - Double(radius + 2) / Double(orbit)
            let segments = 14
            for i in 0..<segments {
                let a0 = trailEnd - 1.0 * Double(segments - i) / Double(segments)
                let a1 = trailEnd - 1.0 * Double(segments - i - 1) / Double(segments)
                var arc = Path()
                arc.addArc(center: center, radius: orbit, startAngle: .radians(a0), endAngle: .radians(a1), clockwise: false)
                context.stroke(arc, with: .color(Theme.schematicRed.opacity(Double(i + 1) / Double(segments))),
                               lineWidth: satellite.primary ? 2 : 1.5)
            }
            let raw = still ? 0.7 : time.truncatingRemainder(dividingBy: Self.cycle) / Self.cycle / 0.65
            guard raw <= 1 else { return }
            let head = CGPoint(x: from.x + (to.x - from.x) * raw, y: from.y + (to.y - from.y) * raw)
            let tailP = max(0, raw - 0.4)
            let tail = CGPoint(x: from.x + (to.x - from.x) * tailP, y: from.y + (to.y - from.y) * tailP)
            var comet = Path()
            comet.move(to: tail)
            comet.addLine(to: head)
            context.stroke(comet, with: .linearGradient(Gradient(colors: [Theme.schematicRed.opacity(0), Theme.schematicRed]),
                                                         startPoint: tail, endPoint: head), lineWidth: 2)
            context.drawLayer { layer in
                layer.addFilter(.shadow(color: Theme.schematicRed, radius: 5))
                layer.fill(Path(ellipseIn: CGRect(x: head.x - 3, y: head.y - 3, width: 6, height: 6)), with: .color(Theme.schematicRed))
            }
        }
    }

    /// Radial bars round the core: still at rest, a slow wave while listening, red and strong while speaking.
    private func drawVoice(_ context: inout GraphicsContext, center: CGPoint, outer: CGFloat, core: CGFloat) {
        let (base, amplitude, color): (Double, Double, Color) = {
            switch phase {
            case .listening: return (0.03, 0.05, Theme.brutalistBlack.opacity(0.85))
            case .speaking: return (0.03, 0.09, Theme.schematicRed)
            default: return (0.03, 0, Theme.brutalistBlack.opacity(0.3))
            }
        }()
        let t = still ? 0 : time
        let start = core / 2 + outer * 0.03
        let count = 64
        for i in 0..<count {
            let a = Double(i) / Double(count) * 2 * .pi
            let wave = (sin(3 * a + 2.4 * t) * 0.5 + 0.5) * (sin(5 * a - 1.3 * t) * 0.5 + 0.5)
            let length = outer * (base + amplitude * wave)
            var bar = Path()
            bar.move(to: point(a, center: center, radius: start))
            bar.addLine(to: point(a, center: center, radius: start + length))
            context.stroke(bar, with: .color(color), style: StrokeStyle(lineWidth: max(1.5, outer * 0.012), lineCap: .round))
        }
    }

    @ViewBuilder
    private func coreGlyph(size: CGFloat) -> some View {
        switch phase {
        case .connecting:
            ProgressView().tint(Theme.brutalistBlack)
        case .listening:
            Image(systemName: "waveform")
                .font(.system(size: size * 0.3, weight: .bold))
                .foregroundColor(Theme.brutalistBlack)
        case .speaking:
            Image(systemName: "speaker.wave.2.fill")
                .font(.system(size: size * 0.28, weight: .bold))
                .foregroundColor(Theme.schematicRed)
        case .idle, .stopped, .couldNotStart:
            Image(systemName: "mic.fill")
                .font(.system(size: size * 0.3, weight: .bold))
                .foregroundColor(Theme.voidWhite)
        }
    }
}

/// One job on the Mac. Running: a progress ring (percent, steps, or a turning arc when the Mac gave neither).
/// Done: black with a check. Failed: red with a cross. Stopped: hollow.
struct JobSatellite: View {
    let satellite: OrbitalInstrument.Satellite
    let size: CGFloat
    let time: TimeInterval
    let still: Bool

    var body: some View {
        ZStack {
            Circle().fill(fill)
            switch satellite.state {
            case .running:
                Circle().stroke(Theme.brutalistBlack.opacity(0.15), lineWidth: ring)
                progressRing
                Text(centreText)
                    .font(.system(size: size * 0.26, weight: .bold, design: .monospaced))
                    .foregroundColor(Theme.schematicRed)
                    .minimumScaleFactor(0.5)
                    .lineLimit(1)
                    .padding(ring + 2)
            case .finished:
                Image(systemName: "checkmark").font(.system(size: size * 0.4, weight: .bold)).foregroundColor(Theme.voidWhite)
            case .failed:
                Image(systemName: "xmark").font(.system(size: size * 0.4, weight: .bold)).foregroundColor(Theme.voidWhite)
            case .stopped:
                Circle().stroke(Theme.brutalistBlack.opacity(0.35), lineWidth: 1)
                RoundedRectangle(cornerRadius: 1).fill(Theme.brutalistBlack.opacity(0.35)).frame(width: size * 0.26, height: size * 0.26)
            }
        }
        .frame(width: size, height: size)
    }

    private var ring: CGFloat { max(2, size * 0.09) }

    private var fill: Color {
        switch satellite.state {
        case .finished: return Theme.brutalistBlack
        case .failed: return Theme.schematicRed
        case .running, .stopped: return Theme.voidWhite
        }
    }

    private var centreText: String {
        if let progress = satellite.progress { return "\(Int((progress * 100).rounded()))%" }
        if let step = satellite.step, let steps = satellite.steps { return "\(step)/\(steps)" }
        return ""
    }

    @ViewBuilder
    private var progressRing: some View {
        if let progress = satellite.progress {
            Circle()
                .trim(from: 0, to: progress)
                .stroke(Theme.schematicRed, style: StrokeStyle(lineWidth: ring, lineCap: .butt))
                .rotationEffect(.degrees(-90))
        } else if let step = satellite.step, let steps = satellite.steps {
            // One arc per step: done steps solid, the current one faint.
            ForEach(0..<steps, id: \.self) { index in
                let gap = steps > 1 ? 0.03 : 0
                Circle()
                    .trim(from: Double(index) / Double(steps) + gap, to: Double(index + 1) / Double(steps) - gap)
                    .stroke(Theme.schematicRed.opacity(index < step - 1 ? 1 : index == step - 1 ? 0.35 : 0), lineWidth: ring)
                    .rotationEffect(.degrees(-90))
            }
        } else {
            Circle()
                .trim(from: 0, to: 0.25)
                .stroke(Theme.schematicRed, style: StrokeStyle(lineWidth: ring, lineCap: .butt))
                .rotationEffect(.degrees(still ? -90 : (time * 180).truncatingRemainder(dividingBy: 360)))
        }
    }
}

struct StateBlock: View {
    let model: ScreenModel

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text("now")
                .font(.system(size: 12, weight: .bold))
                .kerning(2)
                .foregroundColor(Theme.brutalistBlack.opacity(0.6))
            HStack(alignment: .firstTextBaseline, spacing: 10) {
                Text(model.headline)
                    .font(.system(.largeTitle, design: .default, weight: .bold))
                    .foregroundColor(Theme.brutalistBlack)
                    .lineLimit(1)
                    .minimumScaleFactor(0.7)
                if model.isActive {
                    Rectangle()
                        .fill(Theme.schematicRed)
                        .frame(width: 10, height: 10)
                }
                Spacer(minLength: 0)
            }
            if let detail = model.detail {
                Text(detail)
                    .font(.system(.subheadline, design: .monospaced))
                    .foregroundColor(model.detailIsAlert ? Theme.schematicRed : Theme.brutalistBlack.opacity(0.6))
                    .lineLimit(3)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
    }
}

struct JobCard: View {
    let job: ScreenModel.Job
    /// Other open requests still running; each is a small satellite on the orbit.
    let otherRunning: Int

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 10) {
                Text("job")
                    .font(.system(size: 12, weight: .bold))
                    .kerning(2)
                    .foregroundColor(Theme.brutalistBlack)
                if otherRunning > 0 {
                    Text("+\(otherRunning) more running")
                        .font(.system(size: 12, design: .monospaced))
                        .foregroundColor(Theme.brutalistBlack.opacity(0.6))
                        .lineLimit(1)
                        .minimumScaleFactor(0.8)
                }
                Spacer()
                tag
            }
            Text(job.line)
                .font(.system(.footnote, design: .monospaced))
                .foregroundColor(Theme.brutalistBlack)
                .lineLimit(4)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.voidWhite)
        .overlay(Rectangle().stroke(Theme.schematicRed, lineWidth: job.state == .failed ? 2 : 1))
        .accessibilityElement(children: .combine)
    }

    @ViewBuilder
    private var tag: some View {
        let label = Text(tagText).font(.system(size: 12, weight: .bold, design: .monospaced))
        switch job.state {
        case .running:
            HStack(spacing: 6) {
                ProgressView().controlSize(.mini).tint(Theme.schematicRed)
                label.foregroundColor(Theme.schematicRed)
            }
        case .failed:
            label
                .foregroundColor(Theme.voidWhite)
                .padding(.horizontal, 6)
                .padding(.vertical, 2)
                .background(Theme.schematicRed)
        case .finished:
            label.foregroundColor(Theme.brutalistBlack)
        case .stopped:
            label.foregroundColor(Theme.brutalistBlack.opacity(0.6))
        }
    }

    private var tagText: String {
        switch job.state {
        case .running: return "running"
        case .failed: return "failed"
        case .finished: return "done"
        case .stopped: return "stopped"
        }
    }
}

struct PrimaryControl: View {
    let active: Bool
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Label(active ? "Stop" : "Start conversation", systemImage: active ? "stop.fill" : "mic.fill")
                .font(.system(.headline, design: .default, weight: .bold))
                .foregroundColor(active ? Theme.schematicRed : Theme.voidWhite)
                .frame(maxWidth: .infinity, minHeight: 56)
                .background(active ? Theme.voidWhite : Theme.brutalistBlack)
                .overlay(Rectangle().stroke(active ? Theme.schematicRed : Theme.brutalistBlack, lineWidth: 2))
                .contentShape(Rectangle())
        }
        .buttonStyle(PressStyle())
    }
}

struct PressStyle: ButtonStyle {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .scaleEffect(configuration.isPressed && !reduceMotion ? 0.98 : 1)
            .opacity(configuration.isPressed ? 0.85 : 1)
            .animation(.easeOut(duration: 0.12), value: configuration.isPressed)
    }
}

struct GridBackground: View {
    var color: Color
    var body: some View {
        GeometryReader { geo in
            Path { path in
                let width = geo.size.width
                let height = geo.size.height
                let step: CGFloat = 30
                for x in stride(from: 0, through: width, by: step) {
                    path.move(to: CGPoint(x: x, y: 0))
                    path.addLine(to: CGPoint(x: x, y: height))
                }
                for y in stride(from: 0, through: height, by: step) {
                    path.move(to: CGPoint(x: 0, y: y))
                    path.addLine(to: CGPoint(x: width, y: y))
                }
            }
            .stroke(color, lineWidth: 0.5)
        }
    }
}

#if DEBUG
#Preview("Job failed") {
    InstrumentScreen(session: VoiceSession(), demo: ScreenModel.samples["job-failed"])
}

#Preview("Idle") {
    InstrumentScreen(session: VoiceSession(), demo: ScreenModel.samples["idle"])
}
#endif
