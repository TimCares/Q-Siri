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
                    Text(session.route).font(.caption)
                    TextField("Live model", text: $session.model)
                        .textInputAutocapitalization(.never).autocorrectionDisabled()
                        .disabled(session.active)
                    SecureField("Single-use ephemeral token", text: $session.token)
                        .textInputAutocapitalization(.never).autocorrectionDisabled()
                        .disabled(session.active)
                    Text("First run python3 ios/tools/mint_token.py on your Mac. Enter the API key at its hidden prompt, then paste the copied session token here.")
                        .font(.caption)
                    Button(session.active ? "Stop" : "Start") {
                        if session.active { session.stop("Stopped by user") }
                        else { session.start() }
                    }
                }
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
