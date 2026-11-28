import SwiftUI

@main
struct QSiriApp: App {
    @StateObject private var session = VoiceSession()
    var body: some Scene {
        WindowGroup {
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
        }
    }
}
