import SwiftUI
import UIKit

enum Orbital {
    static let canvas = color(dark: 0x000000, light: 0xF3EFE6)
    static let elevated = color(dark: 0x161615, light: 0xFFFCF7)
    static let labelPrimary = color(dark: 0xF4F4F2, light: 0x1C1915)
    static let labelSecondary = color(dark: 0xEBEBF5, darkAlpha: 0.60, light: 0x6B6560)
    static let labelTertiary = color(dark: 0x8E8E93, light: 0x6B6560)
    static let separator = color(dark: 0x38383A, light: 0xDDD6C8)
    static let orbit = color(dark: 0xF4F4F2, light: 0x1C1915)
    static let orbitDim = color(dark: 0xF4F4F2, darkAlpha: 0.35, light: 0x1C1915, lightAlpha: 0.35)
    static let bead = color(dark: 0xF7F6F3, light: 0xFFFCF7)
    static let beadEdge = color(dark: 0xF7F6F3, darkAlpha: 0, light: 0xFFFCF7)
    static let accent = color(dark: 0xD6453D, light: 0xB42318)
    static let signal = color(dark: 0xB42318, light: 0xB42318)
    static let onSignal = color(dark: 0xFFFCF7, light: 0xFFFCF7)
    static let jobQueued = color(dark: 0x8E8E93, light: 0x6B6560)
    static let jobRunning = color(dark: 0xF4F4F2, light: 0x1C1915)
    static let jobCancelling = color(dark: 0x8E8E93, light: 0x6B6560)
    static let jobDone = color(dark: 0xF4F4F2, light: 0x1C1915)
    static let jobFailed = color(dark: 0xD6453D, light: 0xB42318)
    static let specular = color(dark: 0xFFFFFF, darkAlpha: 0.55, light: 0xFFFFFF, lightAlpha: 0.9)
    static let beadShadow = Color(UIColor(rgb: 0x1C1915, alpha: 0.08))

    static let inset: CGFloat = 20
    static let statusTop: CGFloat = 48
    static let statusTopCompact: CGFloat = 32
    static let textGap: CGFloat = 6
    static let stageMin: CGFloat = 24
    static let stripGap: CGFloat = 16
    static let controlBottom: CGFloat = 12
    static let controlHeight: CGFloat = 50
    static let jobRowMin: CGFloat = 44
    static let cardRadius: CGFloat = 16
    static let cardPadding: CGFloat = 16
    static let stripRadius: CGFloat = 22
    static let compactScreenHeight: CGFloat = 700

    private static func color(dark: UInt32, darkAlpha: CGFloat = 1, light: UInt32, lightAlpha: CGFloat = 1) -> Color {
        Color(UIColor { traits in
            traits.userInterfaceStyle == .dark
                ? UIColor(rgb: dark, alpha: darkAlpha)
                : UIColor(rgb: light, alpha: lightAlpha)
        })
    }
}

private extension UIColor {
    convenience init(rgb: UInt32, alpha: CGFloat) {
        self.init(red: CGFloat((rgb >> 16) & 0xFF) / 255,
                  green: CGFloat((rgb >> 8) & 0xFF) / 255,
                  blue: CGFloat(rgb & 0xFF) / 255,
                  alpha: alpha)
    }
}
