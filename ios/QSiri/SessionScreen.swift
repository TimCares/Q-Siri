import SwiftUI

struct SessionScene: Equatable {
    var phase: StagePhase
    var working = false
    var status: String
    var detail = ""
    var jobLine = ""
    var jobRunning = false
    var readBack = ""
}

struct ConfirmationActions {
    var confirm: () -> Void
    var cancel: () -> Void
    var endSession: () -> Void
}

extension VoiceSession {
    var scene: SessionScene {
        let phase: StagePhase
        if !active { phase = endedWithFailure ? .failure : .idle }
        else if !micLive { phase = .connecting }
        else if speaking { phase = .speaking }
        else { phase = .listening }
        let working = active && macToolInFlight > 0
        return SessionScene(phase: phase, working: working, status: status, jobLine: jobLine, jobRunning: working)
    }
}

struct QSiriRootView: View {
    @ObservedObject var session: VoiceSession
    @State private var showingDeveloper = false
    @State private var preview: PreviewState?

    init(session: VoiceSession) {
        self.session = session
        #if DEBUG
        _preview = State(initialValue: PreviewState.fromLaunchArguments())
        #endif
    }

    var body: some View {
        let scene = preview?.scene ?? session.scene
        SessionScreen(
            scene: scene,
            previewing: preview != nil,
            primaryAction: primaryAction,
            confirmation: preview == nil ? nil : ConfirmationActions(
                confirm: { preview = .working },
                cancel: { preview = .listening },
                endSession: { preview = nil }
            ),
            showDeveloper: { showingDeveloper = true }
        )
        .sheet(isPresented: $showingDeveloper) {
            DeveloperSheet(session: session, preview: $preview)
        }
        .sensoryFeedback(trigger: scene.phase) { old, new in
            switch new {
            case .connecting: return .impact(weight: .light)
            case .listening where old == .connecting: return .impact(flexibility: .soft)
            case .confirmation: return .warning
            case .failure: return .error
            default: return nil
            }
        }
    }

    private func primaryAction() {
        if preview != nil { preview = nil; return }
        if session.active { session.stop("Stopped by user", failure: false) }
        else { session.start() }
    }
}

struct SessionScreen: View {
    let scene: SessionScene
    let previewing: Bool
    let primaryAction: () -> Void
    let confirmation: ConfirmationActions?
    let showDeveloper: () -> Void

    var body: some View {
        GeometryReader { geometry in
            let screenHeight = geometry.size.height + geometry.safeAreaInsets.top + geometry.safeAreaInsets.bottom
            let compact = screenHeight < Orbital.compactScreenHeight
            VStack(spacing: 0) {
                StatusLine(text: scene.status)
                    .padding(.top, compact ? Orbital.statusTopCompact : Orbital.statusTop)
                if !scene.detail.isEmpty {
                    Text(scene.detail)
                        .font(.body)
                        .foregroundStyle(Orbital.labelSecondary)
                        .multilineTextAlignment(.center)
                        .lineLimit(scene.phase == .failure ? 3 : 2)
                        .padding(.top, Orbital.textGap)
                }
                OrbitalStage(phase: scene.phase, working: scene.working, compact: compact)
                    .padding(.vertical, Orbital.stageMin)
                    .frame(maxHeight: .infinity)
                    .layoutPriority(-1)
                if scene.phase == .confirmation, !scene.readBack.isEmpty {
                    ReadBackCard(text: scene.readBack)
                        .padding(.bottom, Orbital.stripGap)
                }
                if !scene.jobLine.isEmpty {
                    JobStrip(line: scene.jobLine, running: scene.jobRunning, failed: false)
                        .padding(.bottom, Orbital.stripGap)
                }
                controls
                Button(previewing ? "Developer · state preview" : "Developer", action: showDeveloper)
                    .font(.footnote)
                    .foregroundStyle(Orbital.labelTertiary)
                    .frame(minHeight: 44)
            }
            .padding(.horizontal, Orbital.inset)
            .padding(.bottom, Orbital.controlBottom)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(Orbital.canvas.ignoresSafeArea())
        }
        .dynamicTypeSize(...DynamicTypeSize.accessibility3)
    }

    @ViewBuilder private var controls: some View {
        if scene.phase == .confirmation, let confirmation {
            HStack(spacing: 8) {
                Button("Confirm", action: confirmation.confirm)
                    .buttonStyle(OrbitalCapsuleStyle(kind: .signal))
                Button("Cancel", action: confirmation.cancel)
                    .buttonStyle(OrbitalCapsuleStyle(kind: .outline))
            }
            Button("End session", action: confirmation.endSession)
                .font(.subheadline)
                .foregroundStyle(Orbital.labelSecondary)
                .frame(minHeight: 44)
                .padding(.top, 12)
                .accessibilityHint("Stops voice. Does not approve the pending action.")
        } else {
            let running = scene.phase == .connecting || scene.phase == .listening || scene.phase == .speaking
            Button(running ? "Stop" : "Start", action: primaryAction)
                .buttonStyle(OrbitalCapsuleStyle(kind: .primary))
        }
    }
}

private struct StatusLine: View {
    let text: String

    var body: some View {
        let short = text.split(whereSeparator: \.isWhitespace).count <= 4
        Text(text)
            .font(short ? .largeTitle.weight(.light) : .title2)
            .tracking(short ? 1.2 : 0)
            .foregroundStyle(Orbital.labelPrimary)
            .multilineTextAlignment(.center)
            .lineLimit(3)
            .truncationMode(.tail)
            .frame(maxWidth: .infinity)
            .fixedSize(horizontal: false, vertical: true)
            .accessibilityAddTraits(.isHeader)
    }
}

private struct ReadBackCard: View {
    let text: String
    @State private var fullHeight: CGFloat = 0
    @State private var shownHeight: CGFloat = 0

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(text)
                .lineLimit(4)
                .background(HeightReader(height: $shownHeight))
                .background(alignment: .top) {
                    Text(text)
                        .fixedSize(horizontal: false, vertical: true)
                        .hidden()
                        .background(HeightReader(height: $fullHeight))
                }
            if fullHeight > shownHeight + 1 {
                Text("The rest is spoken.")
                    .foregroundStyle(Orbital.labelSecondary)
            }
        }
        .font(.body)
        .foregroundStyle(Orbital.labelPrimary)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(Orbital.cardPadding)
        .background(Orbital.elevated, in: RoundedRectangle(cornerRadius: Orbital.cardRadius, style: .continuous))
    }
}

private struct HeightReader: View {
    @Binding var height: CGFloat

    var body: some View {
        GeometryReader { proxy in
            Color.clear
                .onAppear { height = proxy.size.height }
                .onChange(of: proxy.size.height) { _, value in height = value }
        }
    }
}

private struct JobStrip: View {
    let line: String
    let running: Bool
    let failed: Bool
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency
    @ScaledMetric(relativeTo: .subheadline) private var dotTop: CGFloat = 6

    var body: some View {
        HStack(alignment: .top, spacing: 8) {
            Circle()
                .fill(failed ? Orbital.jobFailed : running ? Orbital.jobRunning : Orbital.jobDone)
                .frame(width: 8, height: 8)
                .padding(.top, dotTop)
            Text(line)
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(Orbital.labelPrimary)
                .lineLimit(3)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 10)
        .frame(minHeight: Orbital.jobRowMin)
        .orbitalSurface(RoundedRectangle(cornerRadius: Orbital.stripRadius, style: .continuous),
                        reduceTransparency: reduceTransparency)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(line)
    }
}

struct OrbitalCapsuleStyle: ButtonStyle {
    enum Kind { case primary, signal, outline }
    let kind: Kind
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency

    func makeBody(configuration: Configuration) -> some View {
        let solidFallback = reduceTransparency && kind == .primary
        configuration.label
            .font(.body.weight(.semibold))
            .foregroundStyle(foreground(solidFallback))
            .frame(maxWidth: .infinity, minHeight: Orbital.controlHeight)
            .background(fill(solidFallback), in: Capsule())
            .overlay {
                if kind == .outline {
                    Capsule().strokeBorder(Orbital.labelPrimary, lineWidth: 1.5)
                } else if solidFallback {
                    Capsule().strokeBorder(Orbital.separator, lineWidth: 1)
                }
            }
            .contentShape(Capsule())
            .opacity(configuration.isPressed ? 0.8 : 1)
            .modifier(InteractiveGlass(enabled: kind == .primary && !reduceTransparency))
    }

    private func foreground(_ solidFallback: Bool) -> Color {
        switch kind {
        case .primary: return solidFallback ? Orbital.labelPrimary : Orbital.canvas
        case .signal: return Orbital.onSignal
        case .outline: return Orbital.labelPrimary
        }
    }

    private func fill(_ solidFallback: Bool) -> Color {
        switch kind {
        case .primary: return solidFallback ? Orbital.elevated : Orbital.labelPrimary
        case .signal: return Orbital.signal
        case .outline: return .clear
        }
    }
}

private struct InteractiveGlass: ViewModifier {
    let enabled: Bool

    func body(content: Content) -> some View {
        if enabled, #available(iOS 26.0, *) {
            content.glassEffect(.regular.interactive(), in: Capsule())
        } else {
            content
        }
    }
}

private extension View {
    @ViewBuilder
    func orbitalSurface<S: InsettableShape>(_ shape: S, reduceTransparency: Bool) -> some View {
        if reduceTransparency {
            background(Orbital.elevated, in: shape)
                .overlay(shape.strokeBorder(Orbital.separator, lineWidth: 1))
        } else if #available(iOS 26.0, *) {
            glassEffect(.regular, in: shape)
        } else {
            background(.regularMaterial, in: shape)
        }
    }
}

struct DeveloperSheet: View {
    @ObservedObject var session: VoiceSession
    @Binding var preview: PreviewState?
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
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
                }
                .onChange(of: session.gatewayURL) { _, _ in session.saveGatewaySettings() }
                .onChange(of: session.gatewayToken) { _, _ in session.saveGatewaySettings() }
                #if DEBUG
                Section("State preview — not a live session") {
                    Picker("Main screen", selection: $preview) {
                        Text("Live session").tag(PreviewState?.none)
                        ForEach(PreviewState.allCases, id: \.self) { state in
                            Text(state.title).tag(PreviewState?.some(state))
                        }
                    }
                    .disabled(session.active)
                }
                #endif
                Section("Diagnostics — no conversation content") {
                    Text("Latency is an estimate from local speech detection to device playback; it is not an acoustic measurement.")
                        .font(.caption)
                    ShareLink("Share diagnostics", item: session.logs.joined(separator: "\n"))
                    ForEach(Array(session.logs.enumerated()), id: \.offset) { _, line in
                        Text(line).font(.system(.caption, design: .monospaced))
                    }
                }
            }
            .navigationTitle("Developer")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } }
            }
        }
    }
}

// Sample scenes use the interaction map's copy so each screen can be checked on a phone without a live session.
enum PreviewState: String, CaseIterable {
    case idle, connecting, listening, speaking, working, confirmation, confirmationAmbiguous, failure

    var title: String {
        switch self {
        case .confirmationAmbiguous: return "Confirmation, long read-back"
        default: return rawValue.prefix(1).uppercased() + rawValue.dropFirst()
        }
    }

    var scene: SessionScene {
        switch self {
        case .idle:
            return SessionScene(phase: .idle, status: "Ready when you are.")
        case .connecting:
            return SessionScene(phase: .connecting, status: "Connecting…")
        case .listening:
            return SessionScene(phase: .listening, status: "Listening.")
        case .speaking:
            return SessionScene(phase: .speaking, status: "Speaking.")
        case .working:
            return SessionScene(phase: .listening, working: true, status: "Listening — Working on that.",
                                jobLine: "Working on that.", jobRunning: true)
        case .confirmation:
            return SessionScene(phase: .confirmation, status: "Confirm before I continue.",
                                readBack: "Send ‘Running late by 10’ to Alex Test? Say confirm to send.")
        case .confirmationAmbiguous:
            return SessionScene(phase: .confirmation, status: "Confirm before I continue.",
                                detail: "I didn’t catch a yes or no. Say confirm or cancel.",
                                readBack: "Send ‘Running late by 10 minutes, the train stopped outside the station and nobody knows when it will move again. Start without me and I will join as soon as I can.’ to Alex Test? Say confirm to send.")
        case .failure:
            return SessionScene(phase: .failure, status: "I can’t reach your Mac right now.")
        }
    }

    static func fromLaunchArguments() -> PreviewState? {
        UserDefaults.standard.string(forKey: "QSiriPreviewState").flatMap(PreviewState.init(rawValue:))
    }
}
