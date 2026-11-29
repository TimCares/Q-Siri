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
    struct Job: Equatable {
        var state: JobState
        var line: String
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
        job = jobLine.isEmpty ? nil : Job(state: Self.classify(jobLine), line: jobLine)
    }

    private static func classify(_ line: String) -> JobState {
        if line.hasPrefix("Working on that") || line.hasPrefix("Still running") || line == OpenResume.uncheckedLine {
            return .running
        }
        let lower = line.lowercased()
        if ["failed", "interrupted", "rejected", "refused", "unreachable", "couldn't", "could not"].contains(where: lower.contains) {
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
                               jobLine: "The file is on this Mac at ~/Sites/q-siri/index.html. Ran 1 time.", speaking: false),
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

            OrbitalInstrument(phase: model.phase, time: reduceMotion ? 0 : time, onTap: toggle)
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

/// The orbital geometry, scaled to fit inside whatever square the layout gives it.
struct OrbitalInstrument: View {
    let phase: ScreenModel.Phase
    let time: TimeInterval
    let onTap: () -> Void

    private var live: Bool { phase == .connecting || phase == .listening || phase == .speaking }

    var body: some View {
        GeometryReader { geo in
            let side = min(geo.size.width, geo.size.height)
            let center = CGPoint(x: geo.size.width / 2, y: geo.size.height / 2)
            // The marker dot and outer stroke must stay inside the frame.
            let outer = side / 2 - 5
            let arcRadius = outer * 0.72
            let arcWidth = outer * 0.18
            let redRadius = outer * 0.86
            let angle = live ? (time * 12).truncatingRemainder(dividingBy: 360) : 0
            let radians = angle * .pi / 180
            let pulse = phase == .speaking ? (sin(time * 6) + 1) / 2 : 0
            let orb = outer * 0.46

            ZStack {
                Path { path in
                    path.addArc(center: center, radius: arcRadius, startAngle: .degrees(180), endAngle: .degrees(0), clockwise: false)
                }
                .stroke(Theme.brutalistBlack, lineWidth: arcWidth)

                Path { path in
                    path.addArc(center: center, radius: outer * 0.58, startAngle: .degrees(45), endAngle: .degrees(225), clockwise: true)
                }
                .stroke(Theme.voidWhite, lineWidth: outer * 0.046)

                Path { path in
                    path.addArc(center: center, radius: redRadius, startAngle: .degrees(0), endAngle: .degrees(270), clockwise: false)
                }
                .stroke(Theme.schematicRed, style: StrokeStyle(lineWidth: 1, dash: [5, 10],
                                                                dashPhase: phase == .connecting ? -(time * 20).truncatingRemainder(dividingBy: 15) : 0))
                .rotationEffect(.degrees(angle))

                Path { path in
                    path.move(to: center)
                    path.addLine(to: CGPoint(x: center.x + outer * cos(radians), y: center.y + outer * sin(radians)))
                }
                .stroke(Theme.schematicRed, lineWidth: 1)

                Path { path in
                    path.addArc(center: center, radius: outer, startAngle: .degrees(0), endAngle: .degrees(360), clockwise: false)
                }
                .stroke(Theme.brutalistBlack, style: StrokeStyle(lineWidth: 2, dash: [20, 20]))

                Circle()
                    .fill(Theme.schematicRed)
                    .frame(width: 8, height: 8)
                    .position(x: center.x + redRadius * cos(radians), y: center.y + redRadius * sin(radians))

                Circle()
                    .fill(live ? Theme.voidWhite : Theme.brutalistBlack)
                    .overlay(Circle().stroke(Theme.schematicRed, lineWidth: live ? 4 + 4 * pulse : 1))
                    .overlay(orbGlyph(size: orb))
                    .frame(width: orb, height: orb)
                    .contentShape(Circle())
                    .onTapGesture(perform: onTap)
                    .position(center)
                    .animation(.spring(response: 0.3, dampingFraction: 0.6), value: live)
            }
        }
        .accessibilityHidden(true)
    }

    @ViewBuilder
    private func orbGlyph(size: CGFloat) -> some View {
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
