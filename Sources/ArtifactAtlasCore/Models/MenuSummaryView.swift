#if os(macOS)
import AppKit
import SwiftUI

/// What the menu bar item opens: what can go, the last scan of each app, and the Quarantine.
/// Sizes and app names only; the menu bar is seen by whoever sees the screen.
@MainActor
public struct MenuSummaryView: View {
    private let summary: MenuSummary?
    private let live: LiveActivity?
    private let now: Date
    private let update: String?
    /// Nil while a window is open, which has buttons of its own
    private let isRefreshing: Bool?
    private let icon: (MenuSummary.ScannedApp) -> NSImage?
    private let onOpen: (MenuSummaryTarget) -> Void
    private let onRefresh: () -> Void
    private let onQuit: () -> Void
    /// The app whose row is open, one at a time
    @State private var opened: String?

    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.colorSchemeContrast) private var contrast
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency

    public init(
        summary: MenuSummary?,
        live: LiveActivity? = nil,
        now: Date = Date(),
        update: String? = nil,
        isRefreshing: Bool? = nil,
        opened: String? = nil,
        icon: @escaping (MenuSummary.ScannedApp) -> NSImage? = { _ in nil },
        onOpen: @escaping (MenuSummaryTarget) -> Void,
        onRefresh: @escaping () -> Void = {},
        onQuit: @escaping () -> Void
    ) {
        self.summary = summary
        self.live = live
        self.now = now
        self.update = update
        self.isRefreshing = isRefreshing
        self.icon = icon
        self.onOpen = onOpen
        self.onRefresh = onRefresh
        self.onQuit = onQuit
        _opened = State(initialValue: opened)
    }

    static let width: CGFloat = 392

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
            if isRefreshing == false, let need = summary.flatMap(MenuSummaryText.needWindow) {
                Text(need)
                    .font(.system(size: 11))
                    .foregroundColor(colors.ink2)
                    .lineLimit(1)
                    .padding(.horizontal, 16)
                    .padding(.top, 10)
            }
            footer
        }
        .frame(width: MenuSummaryView.width)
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
                // No risk color: files to review first are part of the amount
                Text("Can be removed, after you review it")
                    .font(.system(size: 11))
                    .foregroundColor(colors.ink2)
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
                let isOpen = opened == app.key
                PanelRow(
                    colors: colors,
                    label: MenuSummaryText.spoken(app, now: now, live: live?.app(app)),
                    hint: isOpen ? "Hides what takes the space" : "Shows what takes the space",
                    action: { opened = isOpen ? nil : app.key }
                ) {
                    appRow(app, isOpen: isOpen)
                }
                if isOpen {
                    appParts(app)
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

    private func appRow(_ app: MenuSummary.ScannedApp, isOpen: Bool) -> some View {
        HStack(spacing: 10) {
            RowIcon(image: icon(app), symbol: "macwindow", colors: colors)
            VStack(spacing: 0) {
                HStack(spacing: 0) {
                    Text(app.name)
                        .font(.system(size: 13, weight: .medium))
                        .foregroundColor(colors.ink)
                        .truncationMode(.tail)
                    Spacer(minLength: 8)
                    Sparkline(heights: MenuSummaryLine.heights(app.history.map { $0.bytes }), colors: colors)
                        .frame(width: 40, height: 16)
                    // As wide as the longest size, so that the lines stand under each other
                    Text(MenuSummaryText.size(app.bytes))
                        .font(.system(size: 13, weight: .semibold))
                        .foregroundColor(colors.ink)
                        .minimumScaleFactor(0.85)
                        .frame(width: 76, alignment: .trailing)
                }
                HStack(spacing: 8) {
                    Text(MenuSummaryText.detail(app, now: now, live: live?.app(app)))
                        .foregroundColor(colors.ink2)
                        .minimumScaleFactor(0.85)
                    Spacer(minLength: 0)
                    Text(MenuSummaryText.removable(app))
                        .foregroundColor((app.removableBytes ?? 0) > 0 ? colors.ink : colors.ink2)
                        .layoutPriority(1)
                }
                .font(.system(size: 11))
            }
            .monospacedDigit()
            .lineLimit(1)
            Image(systemName: "chevron.right")
                .font(.system(size: 9, weight: .semibold))
                .foregroundColor(colors.ink2)
                .rotationEffect(.degrees(isOpen ? 90 : 0))
                .frame(width: 10)
                .accessibilityHidden(true)
        }
    }

    /// Below an opened row: what the app's space consists of, what grew most, and Scan Again.
    private func appParts(_ app: MenuSummary.ScannedApp) -> some View {
        let parts = (app.parts ?? []).filter { MenuSummaryText.partName($0.id) != nil }
        return VStack(alignment: .leading, spacing: 0) {
            if parts.isEmpty {
                Text(MenuSummaryText.noParts)
                    .foregroundColor(colors.ink2)
            } else {
                PartsBar(parts: parts, colors: colors)
                    .padding(.bottom, 6)
                ForEach(parts, id: \.id) { part in
                    HStack(spacing: 7) {
                        RoundedRectangle(cornerRadius: 2, style: .continuous)
                            .fill(colors.part(part.id))
                            .frame(width: 8, height: 8)
                            .accessibilityHidden(true)
                        Text(MenuSummaryText.partLabel(part.id, of: app))
                            .foregroundColor(colors.ink2)
                            .minimumScaleFactor(0.85)
                        Spacer(minLength: 8)
                        Text(MenuSummaryText.size(part.bytes))
                            .foregroundColor(colors.ink)
                    }
                    .frame(height: 16)
                    .accessibilityElement(children: .combine)
                }
                let leftovers = MenuSummaryText.liveLines(live, app, now: now) + MenuSummaryText.leftovers(app)
                if !leftovers.isEmpty {
                    Rectangle()
                        .fill(colors.line)
                        .frame(height: 1)
                        .padding(.vertical, 4)
                        .accessibilityHidden(true)
                    ForEach(leftovers) { line in
                        HStack(spacing: 0) {
                            Text(line.name)
                                .foregroundColor(colors.ink2)
                            Spacer(minLength: 8)
                            Text(line.value)
                                .foregroundColor(colors.ink)
                        }
                        .frame(height: 16)
                        .accessibilityElement(children: .combine)
                    }
                }
            }
            // The files themselves are shown in the window, never here
            if MenuSummaryText.newFiles(app) != nil {
                PanelButton(title: "Show New Files", isPrimary: false, isSmall: true, colors: colors, action: { onOpen(.newFiles(name: app.name, bundleId: app.bundleId)) })
                    .accessibilityLabel("Show the new files of \(app.name)")
                    .padding(.top, 8)
            } else {
                PanelButton(title: "Scan Again", isPrimary: false, isSmall: true, colors: colors, action: { onOpen(.app(name: app.name, bundleId: app.bundleId)) })
                    .accessibilityLabel("Scan \(app.name) again")
                    .padding(.top, 8)
            }
        }
        .font(.system(size: 11))
        .monospacedDigit()
        .lineLimit(1)
        .padding(.leading, 50)
        .padding(.trailing, 30)
        .padding(.top, 2)
        .padding(.bottom, 10)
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
            if let isRefreshing, summary?.apps.isEmpty == false {
                PanelButton(title: isRefreshing ? "Refreshing\u{2026}" : "Refresh", isPrimary: false, colors: colors, action: onRefresh)
                    .disabled(isRefreshing)
                    .accessibilityHint("Scans the apps in this list again without opening the window")
            }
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

    /// A part of an app's size, always in the same shade of the ink. No risk color: a part says
    /// what the files are, not what may be removed.
    func part(_ id: String) -> Color {
        switch id {
        case "sessions": return ink
        case "projects": return ink.opacity(0.68)
        case "temp": return ink.opacity(0.46)
        case "models": return ink.opacity(0.31)
        default: return ink.opacity(0.2)
        }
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

/// A row that answers the pointer.
private struct PanelRow<Content: View>: View {
    let colors: MenuSummaryColors
    let label: String
    var hint = "Opens Artifact Atlas"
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
        .accessibilityHint(hint)
    }
}

private struct PanelButton: View {
    let title: String
    let isPrimary: Bool
    var isSmall = false
    let colors: MenuSummaryColors
    let action: () -> Void
    @State private var isHovered = false

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: isSmall ? 6 : 8, style: .continuous)
        Button(action: action) {
            Text(title)
                .font(.system(size: isSmall ? 12 : 13, weight: .medium))
                .foregroundColor(isPrimary ? colors.surface : colors.ink)
                .padding(.horizontal, isSmall ? 11 : 14)
                .frame(maxWidth: isPrimary ? .infinity : nil)
                .frame(height: isSmall ? 24 : 30)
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

/// One bar, a segment for each part, in the order of the list below it.
private struct PartsBar: View {
    let parts: [MenuSummary.Part]
    let colors: MenuSummaryColors

    var body: some View {
        GeometryReader { geometry in
            let widths = MenuSummaryBar.widths(parts.map { $0.bytes }, total: Double(geometry.size.width), gap: 2, least: 3)
            HStack(spacing: 2) {
                ForEach(Array(zip(parts, widths)), id: \.0.id) { part, width in
                    RoundedRectangle(cornerRadius: 2, style: .continuous)
                        .fill(colors.part(part.id))
                        .frame(width: CGFloat(width))
                }
            }
        }
        .frame(height: 8)
        .accessibilityHidden(true)
    }
}

extension MenuSummary.ScannedApp {
    /// Tells its row apart from another app's of the same name.
    var key: String { "\(name)|\(bundleId ?? "")" }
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
