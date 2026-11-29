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
                    Text("Enter the Mac gateway URL and bearer, leave the fallback token empty, and tap Start. Say “Ping the Mac.” To send one iMessage, say the phone number or email and the exact text, wait for them to be repeated, and say yes. Until the Mac has a named test contact, that send is refused.")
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
    /// The Mac tools the voice can reach, in their order on the orbit.
    enum Tool: CaseIterable {
        case mac, weather, message, calendar, request

        var symbol: String {
            switch self {
            case .mac: return "desktopcomputer"
            case .weather: return "cloud.sun"
            case .message: return "message"
            case .calendar: return "calendar"
            case .request: return "doc.text"
            }
        }

        var label: String {
            switch self {
            case .mac: return "mac"
            case .weather: return "weather"
            case .message: return "message"
            case .calendar: return "calendar"
            case .request: return "request"
            }
        }
    }
    struct Job: Equatable {
        var state: JobState
        var line: String
        /// Nil while the line does not say which tool is working ("Working on that.").
        var tool: Tool?
    }

    var phase: Phase
    var detail: String?
    var job: Job?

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

    init(status: String, active: Bool, jobLine: String, speaking: Bool) {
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
        job = jobLine.isEmpty ? nil : Job(state: Self.classify(jobLine), line: jobLine, tool: Self.tool(for: jobLine))
    }

    private static func tool(for line: String) -> Tool? {
        let lower = line.lowercased()
        if lower.hasPrefix("working on that") { return nil }
        if lower.contains("weather") || lower.contains("°c") { return .weather }
        if lower.contains("mac ping") || lower.contains("pong") { return .mac }
        if lower.contains("messages") || lower.contains("imessage") || lower.contains("send") { return .message }
        if lower.contains("calendar") || lower.contains("event") { return .calendar }
        return .request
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
                                   jobLine: "Still running: Writing the landing page, step 2 of 4, 40 percent.", speaking: false),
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
                                                jobLine: session.jobLine, speaking: session.isPlayingReply)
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

            OrbitalInstrument(phase: model.phase, job: model.job, time: time, still: reduceMotion, onTap: toggle)
                .frame(maxWidth: .infinity, minHeight: 120, maxHeight: .infinity)
                .padding(.vertical, 16)
                .opacity(entered ? 1 : 0)
                .scaleEffect(entered ? 1 : 0.96)

            VStack(alignment: .leading, spacing: 16) {
                StateBlock(model: model)
                if let job = model.job { JobCard(job: job) }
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

/// The voice at the centre, the Mac tools it can reach on the orbit. Scales to the square it is given.
struct OrbitalInstrument: View {
    let phase: ScreenModel.Phase
    let job: ScreenModel.Job?
    let time: TimeInterval
    /// Reduce Motion: every moving part holds one still frame.
    let still: Bool
    let onTap: () -> Void

    enum NodeState { case rest, running, failed, done, stopped }

    private static let cycle: TimeInterval = 3.2
    private static let tools = ScreenModel.Tool.allCases

    private var live: Bool { phase == .connecting || phase == .listening || phase == .speaking }

    var body: some View {
        GeometryReader { geo in
            let side = min(geo.size.width, geo.size.height)
            let center = CGPoint(x: geo.size.width / 2, y: geo.size.height / 2)
            let outer = side / 2 - 4
            let node = max(outer * 0.2, 26)
            // Labels sit under each node, so the orbit leaves room for them inside the bezel.
            let showLabels = outer >= 110
            let orbit = outer * (showLabels ? 0.68 : 0.74)
            let core = outer * 0.32

            ZStack {
                Canvas { context, _ in
                    drawBezel(&context, center: center, outer: outer)
                    drawOrbit(&context, center: center, orbit: orbit, node: node, core: core)
                    drawVoice(&context, center: center, outer: outer, core: core)
                }

                ForEach(Array(Self.tools.enumerated()), id: \.offset) { index, tool in
                    ToolNode(tool: tool, state: state(of: tool), size: node, showLabel: showLabels, labelAbove: index == 0)
                        .position(point(index, center: center, radius: orbit))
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

    private func angle(_ index: Int) -> Double {
        -Double.pi / 2 + Double(index) * 2 * .pi / Double(Self.tools.count)
    }

    private func point(_ index: Int, center: CGPoint, radius: CGFloat) -> CGPoint {
        CGPoint(x: center.x + radius * cos(angle(index)), y: center.y + radius * sin(angle(index)))
    }

    private func state(of tool: ScreenModel.Tool) -> NodeState {
        guard let job else { return .rest }
        if let working = job.tool, working != tool { return .rest }
        switch job.state {
        case .running: return .running
        case .failed: return job.tool == nil ? .rest : .failed
        case .finished: return job.tool == nil ? .rest : .done
        case .stopped: return job.tool == nil ? .rest : .stopped
        }
    }

    /// 0...1 progress of the light along spoke `index`, or nil while it rests between runs.
    private func travel(_ index: Int) -> Double? {
        if still { return 0.7 }
        // Without a known tool, the light ripples out to every spoke a beat apart.
        let delay = job?.tool == nil ? Double(index) * 0.35 : 0
        let phase = (time - delay).truncatingRemainder(dividingBy: Self.cycle) / Self.cycle
        let p = (phase < 0 ? phase + 1 : phase) / 0.65
        return p <= 1 ? p : nil
    }

    private func drawBezel(_ context: inout GraphicsContext, center: CGPoint, outer: CGFloat) {
        let sweep = (time * 180).truncatingRemainder(dividingBy: 360)
        for i in 0..<72 {
            let degrees = Double(i) * 5
            let major = i % 6 == 0
            let a = (degrees - 90) * .pi / 180
            let inner = outer * (major ? 0.9 : 0.95)
            var path = Path()
            path.move(to: CGPoint(x: center.x + inner * cos(a), y: center.y + inner * sin(a)))
            path.addLine(to: CGPoint(x: center.x + outer * cos(a), y: center.y + outer * sin(a)))
            var color = Theme.brutalistBlack.opacity(major ? 0.7 : 0.25)
            if i == 0 { color = Theme.schematicRed }
            if phase == .connecting && !still {
                let behind = (sweep - degrees + 360).truncatingRemainder(dividingBy: 360)
                if behind < 90 { color = Theme.schematicRed.opacity(1 - behind / 90) }
            }
            context.stroke(path, with: .color(color), lineWidth: major ? 1.5 : 1)
        }
    }

    private func drawOrbit(_ context: inout GraphicsContext, center: CGPoint, orbit: CGFloat, node: CGFloat, core: CGFloat) {
        let ring = Path(ellipseIn: CGRect(x: center.x - orbit, y: center.y - orbit, width: orbit * 2, height: orbit * 2))
        context.stroke(ring, with: .color(Theme.brutalistBlack.opacity(0.35)), style: StrokeStyle(lineWidth: 1, dash: [2, 5]))

        let spokeStart = core / 2 + core * 0.56
        for (index, tool) in Self.tools.enumerated() {
            let a = angle(index)
            let from = CGPoint(x: center.x + spokeStart * cos(a), y: center.y + spokeStart * sin(a))
            let toRadius = orbit - node / 2 - 3
            let to = CGPoint(x: center.x + toRadius * cos(a), y: center.y + toRadius * sin(a))
            var spoke = Path()
            spoke.move(to: from)
            spoke.addLine(to: to)
            let state = state(of: tool)
            switch state {
            case .failed:
                context.stroke(spoke, with: .color(Theme.schematicRed), lineWidth: 1.5)
            case .done:
                context.stroke(spoke, with: .color(Theme.brutalistBlack.opacity(0.7)), lineWidth: 1.5)
            default:
                context.stroke(spoke, with: .color(Theme.brutalistBlack.opacity(0.18)), lineWidth: 1)
            }
            guard state == .running, let p = travel(index) else { continue }

            let head = CGPoint(x: from.x + (to.x - from.x) * p, y: from.y + (to.y - from.y) * p)
            let tailP = max(0, p - 0.4)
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
            // When the light lands, a ring opens round the node.
            if p > 0.85 {
                let n = point(index, center: center, radius: orbit)
                let grow = (p - 0.85) / 0.15
                let r = node / 2 + 2 + 8 * grow
                context.stroke(Path(ellipseIn: CGRect(x: n.x - r, y: n.y - r, width: r * 2, height: r * 2)),
                               with: .color(Theme.schematicRed.opacity(1 - grow)), lineWidth: 1)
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
            bar.move(to: CGPoint(x: center.x + start * cos(a), y: center.y + start * sin(a)))
            bar.addLine(to: CGPoint(x: center.x + (start + length) * cos(a), y: center.y + (start + length) * sin(a)))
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

struct ToolNode: View {
    let tool: ScreenModel.Tool
    let state: OrbitalInstrument.NodeState
    let size: CGFloat
    let showLabel: Bool
    /// The top node's spoke runs down from it, so its label goes above.
    let labelAbove: Bool

    var body: some View {
        Circle()
            .fill(fill)
            .overlay(Circle().stroke(stroke, lineWidth: state == .rest || state == .stopped ? 1 : 1.5))
            .overlay(
                Image(systemName: tool.symbol)
                    .font(.system(size: size * 0.4, weight: .semibold))
                    .foregroundColor(glyph)
            )
            .frame(width: size, height: size)
            .overlay(alignment: labelAbove ? .bottom : .top) {
                if showLabel {
                    Text(tool.label)
                        .font(.system(size: 10, weight: .bold))
                        .kerning(1.5)
                        .foregroundColor(label)
                        .fixedSize()
                        .offset(y: labelAbove ? -(size + 4) : size + 4)
                }
            }
    }

    private var fill: Color {
        switch state {
        case .failed: return Theme.schematicRed
        case .done: return Theme.brutalistBlack
        default: return Theme.voidWhite
        }
    }

    private var stroke: Color {
        switch state {
        case .rest: return Theme.brutalistBlack.opacity(0.8)
        case .running, .failed: return Theme.schematicRed
        case .done: return Theme.brutalistBlack
        case .stopped: return Theme.brutalistBlack.opacity(0.3)
        }
    }

    private var glyph: Color {
        switch state {
        case .rest: return Theme.brutalistBlack
        case .running: return Theme.schematicRed
        case .failed, .done: return Theme.voidWhite
        case .stopped: return Theme.brutalistBlack.opacity(0.4)
        }
    }

    private var label: Color {
        switch state {
        case .running, .failed: return Theme.schematicRed
        case .stopped: return Theme.brutalistBlack.opacity(0.4)
        default: return Theme.brutalistBlack.opacity(0.7)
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

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text("job")
                    .font(.system(size: 12, weight: .bold))
                    .kerning(2)
                    .foregroundColor(Theme.brutalistBlack)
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
