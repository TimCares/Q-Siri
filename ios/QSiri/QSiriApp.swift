import SwiftUI

@main
struct QSiriApp: App {
    @StateObject private var session = VoiceSession()
    var body: some Scene {
        WindowGroup {
            InstrumentScreen(session: session)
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
import SwiftUI

struct InstrumentScreen: View {
    @ObservedObject var session: VoiceSession
    @State private var rotation: Double = 0
    @State private var isSettingsPresented = false
    
    // Theme colors
    let voidWhite = Color(red: 250/255, green: 250/255, blue: 250/255)
    let brutalistBlack = Color(red: 15/255, green: 15/255, blue: 15/255)
    let schematicRed = Color(red: 255/255, green: 42/255, blue: 42/255)
    
    var body: some View {
        ZStack {
            // Background
            voidWhite.ignoresSafeArea()
            
            // Exposed grids (background)
            GridBackground(color: brutalistBlack.opacity(0.1))
            
            // Massive Orbital Geometry
            GeometryReader { geo in
                let center = CGPoint(x: geo.size.width / 2, y: geo.size.height / 2)
                let radius = min(geo.size.width, geo.size.height) * 0.4
                
                // Black and White concentric arcs
                Path { path in
                    path.addArc(center: center, radius: radius, startAngle: .degrees(180), endAngle: .degrees(0), clockwise: false)
                }
                .stroke(brutalistBlack, lineWidth: 40)
                
                Path { path in
                    path.addArc(center: center, radius: radius - 30, startAngle: .degrees(45), endAngle: .degrees(225), clockwise: true)
                }
                .stroke(voidWhite, lineWidth: 10)
                
                // Thin, structural red lines slowly rotating
                Path { path in
                    path.addArc(center: center, radius: radius + 30, startAngle: .degrees(0), endAngle: .degrees(270), clockwise: false)
                }
                .stroke(schematicRed, style: StrokeStyle(lineWidth: 1, dash: [5, 10]))
                .rotationEffect(.degrees(rotation))
                
                Path { path in
                    path.move(to: center)
                    path.addLine(to: CGPoint(x: center.x + (radius + 60) * cos(rotation * .pi / 180),
                                             y: center.y + (radius + 60) * sin(rotation * .pi / 180)))
                }
                .stroke(schematicRed, lineWidth: 1)
                
                // Concentric circles in brutalist black
                Path { path in
                    path.addArc(center: center, radius: radius + 60, startAngle: .degrees(0), endAngle: .degrees(360), clockwise: false)
                }
                .stroke(brutalistBlack, style: StrokeStyle(lineWidth: 2, dash: [20, 20]))
                
                // Intersection markers
                Circle()
                    .fill(schematicRed)
                    .frame(width: 8, height: 8)
                    .position(x: center.x + (radius + 30) * cos(rotation * .pi / 180), y: center.y + (radius + 30) * sin(rotation * .pi / 180))
            }
            
            // UI Overlay
            VStack {
                HStack {
                    Text("q-siri module")
                        .font(.system(size: 14, weight: .bold, design: .default))
                        .textCase(.lowercase)
                        .kerning(2)
                        .foregroundColor(brutalistBlack)
                    Spacer()
                    Button(action: {
                        isSettingsPresented = true
                    }) {
                        Image(systemName: "slider.horizontal.3")
                            .foregroundColor(brutalistBlack)
                            .font(.system(size: 18, weight: .bold))
                    }
                }
                .padding()
                
                Spacer()
                
                // Central luminous orb / state indicator
                Circle()
                    .fill(session.active ? voidWhite : brutalistBlack)
                    .frame(width: 100, height: 100)
                    .overlay(
                        Circle().stroke(schematicRed, lineWidth: session.active ? 4 : 1)
                    )
                    .shadow(color: session.active ? .white.opacity(0.9) : .clear, radius: 30)
                    .onTapGesture {
                        if session.active { session.stop("Stopped by user") }
                        else { session.start() }
                    }
                    .animation(.spring(response: 0.3, dampingFraction: 0.6), value: session.active)
                
                Spacer()
                
                // Data points & status
                VStack(spacing: 0) {
                    HStack {
                        Text("status")
                            .font(.system(size: 12, weight: .bold))
                            .textCase(.lowercase)
                            .foregroundColor(brutalistBlack)
                        Spacer()
                        Text(session.status)
                            .font(.system(size: 12, design: .monospaced))
                            .foregroundColor(schematicRed)
                    }
                    .padding()
                    
                    Rectangle()
                        .fill(schematicRed)
                        .frame(height: 1)
                    
                    if !session.jobLine.isEmpty {
                        HStack {
                            Text("job")
                                .font(.system(size: 12, weight: .bold))
                                .textCase(.lowercase)
                                .foregroundColor(brutalistBlack)
                            Spacer()
                            Text(session.jobLine)
                                .font(.system(size: 12, design: .monospaced))
                                .foregroundColor(brutalistBlack)
                                .lineLimit(1)
                                .truncationMode(.tail)
                        }
                        .padding()
                        
                        Rectangle()
                            .fill(schematicRed)
                            .frame(height: 1)
                    }
                    
                    HStack {
                        Text("runtime")
                            .font(.system(size: 12, weight: .bold))
                            .textCase(.lowercase)
                            .foregroundColor(brutalistBlack)
                        Spacer()
                        Text(session.runtimeLabel)
                            .font(.system(size: 12, design: .monospaced))
                            .foregroundColor(brutalistBlack)
                    }
                    .padding()
                }
                .background(voidWhite)
                .border(schematicRed, width: 1)
                .padding()
            }
        }
        .onAppear {
            withAnimation(.linear(duration: 30).repeatForever(autoreverses: false)) {
                rotation = 360
            }
        }
        .sheet(isPresented: $isSettingsPresented) {
            DebugFormView(session: session)
        }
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
