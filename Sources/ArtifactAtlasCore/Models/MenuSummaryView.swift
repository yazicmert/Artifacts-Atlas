#if os(macOS)
import AppKit
import SwiftUI

/// What a click in the menu bar summary asks for.
public enum MenuSummaryTarget: Equatable, Sendable {
    case window
    case app(String)
    case quarantine
    case update
}

/// What the menu bar item opens: what can go, the last scan of each app, and the Quarantine.
/// Sizes and app names only; the menu bar is seen by whoever sees the screen.
@MainActor
public struct MenuSummaryView: View {
    private let summary: MenuSummary?
    private let now: Date
    private let update: String?
    private let icon: (MenuSummary.ScannedApp) -> NSImage?
    private let onOpen: (MenuSummaryTarget) -> Void
    private let onQuit: () -> Void

    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.colorSchemeContrast) private var contrast
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency

    public init(
        summary: MenuSummary?,
        now: Date = Date(),
        update: String? = nil,
        icon: @escaping (MenuSummary.ScannedApp) -> NSImage? = { _ in nil },
        onOpen: @escaping (MenuSummaryTarget) -> Void,
        onQuit: @escaping () -> Void
    ) {
        self.summary = summary
        self.now = now
        self.update = update
        self.icon = icon
        self.onOpen = onOpen
        self.onQuit = onQuit
    }

    private var colors: MenuSummaryColors {
        MenuSummaryColors(dark: colorScheme == .dark, highContrast: contrast == .increased)
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            if let summary, !summary.apps.isEmpty {
                header(MenuSummaryText.headline(summary))
                rule
                appList(summary)
            } else {
                noScan
            }
            if let quarantine = summary?.quarantine, quarantine.heldBytes > 0 {
                rule
                quarantineRow(quarantine)
                    .padding(6)
            }
            if let update {
                rule
                updateRow(MenuSummaryText.updateAvailable(update))
                    .padding(6)
            }
            rule
            footer
        }
        .frame(width: 372)
        // Nearly solid, so the text is as readable over a bright desktop picture as over a dark one
        .background(colors.surface.opacity(reduceTransparency || contrast == .increased ? 1 : 0.94))
    }

    private var rule: some View {
        Rectangle()
            .fill(colors.line)
            .frame(height: 1)
            .padding(.horizontal, 16)
            .accessibilityHidden(true)
    }

    private func header(_ headline: MenuSummaryText.Headline) -> some View {
        VStack(alignment: .leading, spacing: 1) {
            if headline.isAmount {
                HStack(spacing: 5) {
                    RemovableDot(colors: colors)
                    Text("Can be removed")
                        .font(.system(size: 11))
                        .foregroundColor(colors.ink2)
                }
            }
            Text(headline.title)
                .font(.system(size: headline.isAmount ? 26 : 17, weight: .semibold))
                .monospacedDigit()
                .foregroundColor(colors.ink)
                .lineLimit(1)
                .minimumScaleFactor(0.7)
            Text(headline.detail)
                .font(.system(size: 11))
                .foregroundColor(colors.ink2)
                .lineLimit(1)
        }
        .padding(.horizontal, 16)
        .padding(.top, 14)
        .padding(.bottom, 12)
        .accessibilityElement(children: .combine)
    }

    private var noScan: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text("No scan yet")
                .font(.system(size: 15, weight: .semibold))
                .foregroundColor(colors.ink)
            Text("Scan an app in Artifact Atlas to see its size here.")
                .font(.system(size: 12))
                .foregroundColor(colors.ink2)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 18)
        .accessibilityElement(children: .combine)
    }

    private func appList(_ summary: MenuSummary) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            ForEach(Array(summary.apps.enumerated()), id: \.offset) { _, app in
                PanelRow(colors: colors, label: MenuSummaryText.spoken(app, now: now), action: { onOpen(.app(app.name)) }) {
                    appRow(app)
                }
            }
            if summary.moreApps > 0 {
                Text("\(summary.moreApps) more in Artifact Atlas")
                    .font(.system(size: 11))
                    .foregroundColor(colors.ink2)
                    .padding(.leading, 50)
                    .padding(.vertical, 5)
            }
        }
        .padding(6)
    }

    private func appRow(_ app: MenuSummary.ScannedApp) -> some View {
        HStack(spacing: 0) {
            RowIcon(image: icon(app), symbol: "macwindow", colors: colors)
                .padding(.trailing, 10)
            VStack(alignment: .leading, spacing: 0) {
                Text(app.name)
                    .font(.system(size: 13, weight: .medium))
                    .foregroundColor(colors.ink)
                Text(MenuSummaryText.detail(app, now: now))
                    .font(.system(size: 11))
                    .monospacedDigit()
                    .foregroundColor(colors.ink2)
                    .minimumScaleFactor(0.85)
            }
            .lineLimit(1)
            .truncationMode(.tail)
            Spacer(minLength: 8)
            Sparkline(heights: MenuSummaryLine.heights(app.history.map { $0.bytes }), colors: colors)
                .frame(width: 40, height: 18)
                .padding(.trailing, 8)
            VStack(alignment: .trailing, spacing: 0) {
                Text(MenuSummaryText.size(app.bytes))
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundColor(colors.ink)
                if let removable = app.removableBytes, removable > 0 {
                    HStack(spacing: 5) {
                        RemovableDot(colors: colors)
                        Text("\(MenuSummaryText.size(removable)) removable")
                            .font(.system(size: 11))
                            .foregroundColor(colors.ink2)
                    }
                }
            }
            .monospacedDigit()
            .lineLimit(1)
            .minimumScaleFactor(0.85)
            .frame(width: 118, alignment: .trailing)
        }
    }

    private func quarantineRow(_ quarantine: MenuSummary.Quarantine) -> some View {
        let details = MenuSummaryText.quarantineDetails(quarantine, now: now)
        let size = MenuSummaryText.size(quarantine.heldBytes)
        return PanelRow(
            colors: colors,
            label: (["Quarantine, \(size)"] + details).joined(separator: ". "),
            action: { onOpen(.quarantine) }
        ) {
            HStack(spacing: 0) {
                RowIcon(image: nil, symbol: "checkmark.shield", colors: colors)
                    .padding(.trailing, 10)
                VStack(alignment: .leading, spacing: 0) {
                    Text("Quarantine")
                        .font(.system(size: 13, weight: .medium))
                        .foregroundColor(colors.ink)
                    ForEach(details, id: \.self) { line in
                        Text(line)
                            .font(.system(size: 11))
                            .monospacedDigit()
                            .foregroundColor(colors.ink2)
                    }
                }
                .lineLimit(1)
                Spacer(minLength: 8)
                Text(size)
                    .font(.system(size: 13, weight: .semibold))
                    .monospacedDigit()
                    .foregroundColor(colors.ink)
            }
        }
    }

    /// One quiet line. The window asks before anything is downloaded, as its own button does.
    private func updateRow(_ title: String) -> some View {
        PanelRow(colors: colors, label: title, action: { onOpen(.update) }) {
            HStack(spacing: 0) {
                RowIcon(image: nil, symbol: "arrow.down.circle", colors: colors)
                    .padding(.trailing, 10)
                Text(title)
                    .font(.system(size: 13, weight: .medium))
                    .monospacedDigit()
                    .foregroundColor(colors.ink)
                    .lineLimit(1)
                Spacer(minLength: 0)
            }
        }
    }

    private var footer: some View {
        HStack(spacing: 8) {
            PanelButton(title: "Open Artifact Atlas", isPrimary: true, colors: colors, action: { onOpen(.window) })
            PanelButton(title: "Quit", isPrimary: false, colors: colors, action: onQuit)
                .accessibilityLabel("Quit Artifact Atlas")
        }
        .padding(.horizontal, 16)
        .padding(.top, 12)
        .padding(.bottom, 14)
    }
}

/// The window's own inks (src/ui/public/styles.css). Fixed colors, not `.secondary`: in the menu
/// bar's panel those take on the desktop picture behind it.
struct MenuSummaryColors {
    let dark: Bool
    let highContrast: Bool

    private static func hex(_ value: UInt32) -> Color {
        Color(
            .sRGB,
            red: Double((value >> 16) & 0xFF) / 255,
            green: Double((value >> 8) & 0xFF) / 255,
            blue: Double(value & 0xFF) / 255,
            opacity: 1
        )
    }

    var surface: Color { Self.hex(dark ? 0x1A1A19 : 0xFCFCFB) }
    var ink: Color { Self.hex(dark ? 0xEDEDEB : 0x1B1B1A) }
    var ink2: Color { highContrast ? ink : Self.hex(dark ? 0xB4B4AF : 0x5C5C58) }
    var line: Color { highContrast ? ink2.opacity(0.6) : Self.hex(dark ? 0x3A3A37 : 0xDCDCD7) }
    var fill: Color { ink.opacity(dark ? 0.09 : 0.06) }
    /// The risk color of "Safe to remove", always beside words that say so
    var safe: Color { Self.hex(dark ? 0x2FBF2F : 0x0CA30C) }
}

private struct RemovableDot: View {
    let colors: MenuSummaryColors

    var body: some View {
        Circle()
            .fill(colors.safe)
            .frame(width: 6, height: 6)
            .accessibilityHidden(true)
    }
}

/// The icon of the user's own copy of the app, or a plain symbol.
private struct RowIcon: View {
    let image: NSImage?
    let symbol: String
    let colors: MenuSummaryColors

    var body: some View {
        Group {
            if let image, !image.isTemplate {
                Image(nsImage: image)
                    .resizable()
                    .interpolation(.high)
                    .aspectRatio(contentMode: .fit)
            } else {
                RoundedRectangle(cornerRadius: 7, style: .continuous)
                    .fill(colors.fill)
                    .overlay(mark)
                    // As large as the drawn part of an app icon, which has a margin of its own
                    .padding(2)
            }
        }
        .frame(width: 30, height: 30)
        .accessibilityHidden(true)
    }

    @ViewBuilder
    private var mark: some View {
        if let image {
            Image(nsImage: image)
                .resizable()
                .renderingMode(.template)
                .aspectRatio(contentMode: .fit)
                .frame(width: 16, height: 16)
                .foregroundColor(colors.ink)
        } else {
            Image(systemName: symbol)
                .font(.system(size: 13))
                .foregroundColor(colors.ink2)
        }
    }
}

/// A row that answers the pointer and opens the window.
private struct PanelRow<Content: View>: View {
    let colors: MenuSummaryColors
    let label: String
    let action: () -> Void
    @ViewBuilder let content: () -> Content
    @State private var isHovered = false

    var body: some View {
        Button(action: action) {
            content()
                .padding(.horizontal, 10)
                .padding(.vertical, 6)
                .frame(maxWidth: .infinity, minHeight: 44)
                .background(
                    RoundedRectangle(cornerRadius: 8, style: .continuous)
                        .fill(isHovered ? colors.fill : Color.clear)
                )
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .onHover { isHovered = $0 }
        .accessibilityLabel(label)
        .accessibilityHint("Opens Artifact Atlas")
    }
}

private struct PanelButton: View {
    let title: String
    let isPrimary: Bool
    let colors: MenuSummaryColors
    let action: () -> Void
    @State private var isHovered = false

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: 8, style: .continuous)
        Button(action: action) {
            Text(title)
                .font(.system(size: 13, weight: .medium))
                .foregroundColor(isPrimary ? colors.surface : colors.ink)
                .padding(.horizontal, 14)
                .frame(maxWidth: isPrimary ? .infinity : nil)
                .frame(height: 30)
                .background(shape.fill(fillColor))
                .overlay(shape.strokeBorder(isPrimary ? Color.clear : colors.line, lineWidth: 1))
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .onHover { isHovered = $0 }
    }

    private var fillColor: Color {
        if isPrimary { return colors.ink.opacity(isHovered ? 0.86 : 1) }
        return isHovered ? colors.fill : Color.clear
    }
}

/// The sizes of the last scans, oldest first, with the newest marked. Empty for a single scan.
private struct Sparkline: View {
    let heights: [Double]
    let colors: MenuSummaryColors

    var body: some View {
        GeometryReader { geometry in
            let points = positions(in: geometry.size)
            ZStack {
                Path { path in
                    guard let first = points.first else { return }
                    path.move(to: first)
                    for point in points.dropFirst() {
                        path.addLine(to: point)
                    }
                }
                .stroke(colors.ink2, style: StrokeStyle(lineWidth: 1.5, lineCap: .round, lineJoin: .round))
                if let last = points.last {
                    Circle()
                        .fill(colors.ink)
                        .frame(width: 5, height: 5)
                        .position(last)
                }
            }
        }
        .accessibilityHidden(true)
    }

    private func positions(in size: CGSize) -> [CGPoint] {
        guard heights.count > 1 else { return [] }
        let inset: CGFloat = 3
        let width = size.width - inset * 2
        let height = size.height - inset * 2
        return heights.enumerated().map { index, share in
            CGPoint(
                x: inset + width * CGFloat(index) / CGFloat(heights.count - 1),
                y: inset + height * (1 - CGFloat(share))
            )
        }
    }
}

/// The real picture of a scanned app: the icon of the user's own copy (the app is found and its
/// icon read by the system; it is never opened), else the icon the backend copied (an editor
/// extension's), else a logo that ships with the app, as a template drawn in the panel's ink.
@MainActor
public enum MenuSummaryPicture {
    private static var found: [String: NSImage] = [:]

    public static func image(for app: MenuSummary.ScannedApp, dataDirectory: URL) -> NSImage? {
        let key = [app.bundleId, app.icon, app.logo].map { $0 ?? "" }.joined(separator: "|")
        if let known = found[key] { return known }
        let image = installed(app.bundleId) ?? copied(app.icon, in: dataDirectory) ?? shipped(app.logo)
        if let image { found[key] = image }
        return image
    }

    private static func installed(_ bundleId: String?) -> NSImage? {
        guard let bundleId, !bundleId.isEmpty,
              let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: bundleId) else { return nil }
        return NSWorkspace.shared.icon(forFile: url.path)
    }

    private static func copied(_ name: String?, in dataDirectory: URL) -> NSImage? {
        guard let name, name.range(of: "^[0-9a-f]{24}\\.png$", options: .regularExpression) != nil else { return nil }
        return NSImage(contentsOf: dataDirectory.appendingPathComponent("menu-icons").appendingPathComponent(name))
    }

    private static func shipped(_ name: String?) -> NSImage? {
        guard let name, name.range(of: "^[a-z0-9]+$", options: .regularExpression) != nil else { return nil }
        let folders = [
            Bundle.main.resourceURL?.appendingPathComponent("app/src/ui/public/logos"),
            // Development, from the repository
            URL(fileURLWithPath: FileManager.default.currentDirectoryPath).appendingPathComponent("src/ui/public/logos")
        ]
        for folder in folders.compactMap({ $0 }) {
            if let image = NSImage(contentsOf: folder.appendingPathComponent("\(name).svg")) {
                image.isTemplate = true
                return image
            }
        }
        return nil
    }
}
#endif
