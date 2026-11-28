import SwiftUI

@main
struct QSiriApp: App {
    @StateObject private var session = VoiceSession()
    var body: some Scene {
        WindowGroup {
            QSiriRootView(session: session)
        }
    }
}
