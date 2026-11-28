import SwiftUI

enum StagePhase: String, CaseIterable, Equatable {
    case idle, connecting, listening, speaking, confirmation, failure

    // Degrees per second, clockwise positive. Zero means the accent arc is absent or held.
    var arcVelocity: Double {
        switch self {
        case .connecting: return 360 / 12
        case .listening: return 360 / 8
        case .speaking: return -360 / 3.2
        case .idle, .confirmation, .failure: return 0
        }
    }

    var showsTravellingArc: Bool { self == .connecting || self == .listening || self == .speaking }
}

struct OrbitalStage: View {
    let phase: StagePhase
    let working: Bool
    let compact: Bool

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.colorSchemeContrast) private var contrast
    @Environment(\.colorScheme) private var scheme
    @State private var motion = StageMotion()
    @State private var settled = true

    private var usesCompactGeometry: Bool { compact || phase == .confirmation }
    private var outerDiameter: CGFloat { usesCompactGeometry ? 210 : 280 }

    private var isStatic: Bool {
        if reduceMotion { return true }
        switch phase {
        case .idle, .failure, .confirmation: return true
        case .connecting, .listening, .speaking: return false
        }
    }

    var body: some View {
        TimelineView(.animation(minimumInterval: nil, paused: settled && isStatic)) { timeline in
            Canvas { context, size in
                let now = timeline.date.timeIntervalSinceReferenceDate
                draw(in: &context, size: size, now: now)
            }
        }
        .frame(maxWidth: .infinity, minHeight: 72, idealHeight: outerDiameter + 12, maxHeight: outerDiameter + 12)
        .accessibilityHidden(true)
        .onAppear { motion.reset(to: phase) }
        .onChange(of: phase) { old, new in
            motion.transition(from: old, to: new, at: Date().timeIntervalSinceReferenceDate)
        }
        .task(id: phase) {
            settled = false
            try? await Task.sleep(for: .milliseconds(700))
            if !Task.isCancelled { settled = true }
        }
    }

    private func draw(in context: inout GraphicsContext, size: CGSize, now: TimeInterval) {
        let sinceChange = now - motion.changedAt
        let angle = reduceMotion ? 0 : motion.angle(at: now)
        let crossfades = motion.previous != motion.current
            && !(motion.previous.showsTravellingArc && motion.current.showsTravellingArc)
        let fade = crossfades ? min(1, max(0, sinceChange / 0.25)) : 1
        if fade < 1 {
            var old = context
            old.opacity = 1 - fade
            drawPhase(motion.previous, in: &old, size: size, now: now, sinceChange: .infinity, angle: angle)
        }
        var current = context
        current.opacity = fade
        drawPhase(motion.current, in: &current, size: size, now: now, sinceChange: sinceChange, angle: angle)
    }

    private func drawPhase(_ phase: StagePhase, in context: inout GraphicsContext, size: CGSize,
                           now: TimeInterval, sinceChange: TimeInterval, angle: Double) {
        let compactGeometry = compact || phase == .confirmation
        let fit = min(1, min(size.width, size.height) / ((compactGeometry ? 210 : 280) + 12))
        let center = CGPoint(x: size.width / 2, y: size.height / 2)
        let sphereR = (compactGeometry ? 72 : 96) / 2 * fit
        let innerR = (compactGeometry ? 120 : 160) / 2 * fit
        let middleR = (compactGeometry ? 164 : 220) / 2 * fit
        let outerR = (compactGeometry ? 210 : 280) / 2 * fit
        let highContrast = contrast == .increased
        let innerW: CGFloat = highContrast ? 2 : 1
        let middleW: CGFloat = highContrast ? 2.5 : 1.5
        let outerW: CGFloat = highContrast ? 3 : 2
        let accentW: CGFloat = highContrast ? 3.5 : 2
        let liveWork = working && phase.showsTravellingArc

        context.stroke(circle(center, innerR), with: .color(Orbital.orbitDim),
                       style: StrokeStyle(lineWidth: innerW, lineCap: .round))

        var middle = context
        switch phase {
        case .idle: middle.opacity *= 0.35
        case .connecting: middle.opacity *= 0.35 + 0.65 * min(1, max(0, sinceChange / 0.6))
        default: break
        }
        middle.stroke(circle(center, middleR), with: .color(Orbital.orbit),
                      style: StrokeStyle(lineWidth: middleW, lineCap: .round))

        if phase == .failure {
            context.stroke(arc(center, outerR, from: 20, to: 340), with: .color(Orbital.orbitDim),
                           style: StrokeStyle(lineWidth: outerW, lineCap: .round))
        } else if liveWork {
            let travel = reduceMotion ? 0 : now * 40
            context.stroke(circle(center, outerR), with: .color(Orbital.orbitDim),
                           style: StrokeStyle(lineWidth: outerW, lineCap: .round,
                                              dash: [6 - outerW, 4 + outerW], dashPhase: -travel))
            if reduceMotion {
                context.stroke(arc(center, outerR, from: 0, to: 90), with: .color(Orbital.accent),
                               style: StrokeStyle(lineWidth: accentW, lineCap: .round))
            }
        } else {
            context.stroke(circle(center, outerR), with: .color(Orbital.orbitDim),
                           style: StrokeStyle(lineWidth: outerW, lineCap: .round))
        }

        if phase.showsTravellingArc {
            let sweep = 110.0
            let (from, to) = phase.arcVelocity < 0 ? (angle, angle + sweep) : (angle - sweep, angle)
            context.stroke(arc(center, middleR, from: from, to: to), with: .color(Orbital.accent),
                           style: StrokeStyle(lineWidth: accentW, lineCap: .round))
            let head = point(center, middleR, angle)
            context.fill(circle(head, 2), with: .color(Orbital.accent))
        } else if phase == .confirmation {
            let progress = reduceMotion ? 1 : min(1, max(0, sinceChange / 0.35))
            let eased = 1 - (1 - progress) * (1 - progress)
            let sweep = 110 + 250 * eased
            context.stroke(arc(center, middleR, from: angle - sweep, to: angle), with: .color(Orbital.accent),
                           style: StrokeStyle(lineWidth: accentW, lineCap: .round))
        }

        if phase == .failure {
            context.fill(circle(center, 6), with: .color(Orbital.orbit))
        } else {
            drawSphere(in: &context, center: center, radius: sphereR, now: now,
                       pulsing: phase == .speaking && !reduceMotion, highContrast: highContrast)
        }
    }

    private func drawSphere(in context: inout GraphicsContext, center: CGPoint, radius: CGFloat,
                            now: TimeInterval, pulsing: Bool, highContrast: Bool) {
        var sphere = context
        if pulsing { sphere.opacity *= 0.93 + 0.07 * cos(2 * .pi * now) }
        let body = circle(center, radius)
        if scheme == .dark {
            let gradient = Gradient(stops: [
                .init(color: Orbital.bead, location: 0),
                .init(color: Orbital.bead, location: 0.82),
                .init(color: Orbital.beadEdge, location: 1),
            ])
            sphere.fill(body, with: .radialGradient(gradient, center: center, startRadius: 0, endRadius: radius))
        } else {
            sphere.drawLayer { layer in
                layer.addFilter(.shadow(color: Orbital.beadShadow, radius: 12, x: 0, y: 8))
                layer.fill(body, with: .color(Orbital.bead))
            }
            sphere.stroke(body, with: .color(Orbital.orbit), lineWidth: 1)
        }
        if !highContrast {
            sphere.stroke(arc(center, radius * 0.66, from: 292, to: 338), with: .color(Orbital.specular),
                          style: StrokeStyle(lineWidth: max(1.5, radius * 0.07), lineCap: .round))
        }
    }

    private func circle(_ center: CGPoint, _ radius: CGFloat) -> Path {
        Path(ellipseIn: CGRect(x: center.x - radius, y: center.y - radius, width: radius * 2, height: radius * 2))
    }

    // Angles are degrees clockwise from 12 o'clock.
    private func arc(_ center: CGPoint, _ radius: CGFloat, from: Double, to: Double) -> Path {
        var path = Path()
        path.addArc(center: center, radius: radius, startAngle: .degrees(from - 90),
                    endAngle: .degrees(to - 90), clockwise: false)
        return path
    }

    private func point(_ center: CGPoint, _ radius: CGFloat, _ degrees: Double) -> CGPoint {
        let radians = degrees * .pi / 180
        return CGPoint(x: center.x + radius * sin(radians), y: center.y - radius * cos(radians))
    }
}

// Carries the accent arc's angle across phase changes so speed and direction changes do not jump.
private struct StageMotion {
    var previous: StagePhase = .idle
    var current: StagePhase = .idle
    var changedAt: TimeInterval = 0
    private var anchorAngle: Double = 0
    private var anchorTime: TimeInterval = 0
    private var velocity: Double = 0
    private static let confirmationStop = 0.35

    func angle(at time: TimeInterval) -> Double {
        let elapsed = max(0, time - anchorTime)
        if current == .confirmation {
            let progress = min(1, elapsed / Self.confirmationStop)
            return anchorAngle + velocity * Self.confirmationStop / 2 * (1 - (1 - progress) * (1 - progress))
        }
        return anchorAngle + velocity * elapsed
    }

    mutating func reset(to phase: StagePhase) {
        previous = phase
        current = phase
        velocity = phase.arcVelocity
        anchorAngle = 0
        anchorTime = Date().timeIntervalSinceReferenceDate
        changedAt = 0
    }

    mutating func transition(from old: StagePhase, to new: StagePhase, at time: TimeInterval) {
        anchorAngle = angle(at: time).truncatingRemainder(dividingBy: 360)
        if !old.showsTravellingArc && new.showsTravellingArc { anchorAngle = 0 }
        if new == .confirmation {
            velocity = old.showsTravellingArc ? old.arcVelocity : 0
        } else {
            velocity = new.arcVelocity
        }
        anchorTime = time
        previous = old
        current = new
        changedAt = time
    }
}
