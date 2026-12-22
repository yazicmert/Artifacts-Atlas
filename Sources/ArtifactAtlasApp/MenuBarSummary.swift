import SwiftUI
import AppKit
import WebKit
import ArtifactAtlasCore

/// The menu bar summary: off until the user turns it on in Settings, which the window does
/// through this bridge. The setting is kept by the Mac app.
enum MenuBarSetting {
    static let key = "showMenuBarSummary"
    static var isOn: Bool { UserDefaults.standard.bool(forKey: key) }
}

/// Answers the window's Settings: `null` asks whether the summary is on, true or false changes it.
/// Only the app's own page is answered.
@MainActor
final class MenuBarBridge: NSObject, WKScriptMessageHandlerWithReply {
    nonisolated static let name = "atlasMenuBar"

    func userContentController(
        _ userContentController: WKUserContentController,
        didReceive message: WKScriptMessage
    ) async -> (Any?, String?) {
        guard message.frameInfo.isMainFrame, message.frameInfo.securityOrigin.host == "127.0.0.1" else {
            return (nil, "NOT_ALLOWED")
        }
        if let on = message.body as? Bool {
            UserDefaults.standard.set(on, forKey: MenuBarSetting.key)
        }
        return (MenuBarSetting.isOn, nil)
    }
}

/// The content of the menu bar item. It reads the numbers each time it is opened.
@MainActor
struct MenuBarSummaryContent: View {
    let dataDirectory: URL
    let dockMenu: DockMenuController
    @Environment(\.openWindow) private var openWindow
    @State private var summary: MenuSummary?
    @State private var readAt = Date()

    var body: some View {
        MenuSummaryView(
            summary: summary,
            now: readAt,
            icon: { MenuSummaryPicture.image(for: $0, dataDirectory: dataDirectory) },
            onOpen: { target in
                open()
                if target == .quarantine { dockMenu.ask("quarantine") }
            },
            onQuit: { NSApp.terminate(nil) }
        )
        .onAppear(perform: read)
        .onReceive(NotificationCenter.default.publisher(for: NSWindow.didBecomeKeyNotification)) { _ in read() }
    }

    private func read() {
        readAt = Date()
        summary = MenuSummary.load(from: dataDirectory)
    }

    private func open() {
        NSApp.setActivationPolicy(.regular)
        if let window = AtlasWindows.open.first {
            if window.isMiniaturized { window.deminiaturize(nil) }
            window.makeKeyAndOrderFront(nil)
        } else {
            openWindow(id: AtlasWindows.mainID)
        }
        NSApp.activate(ignoringOtherApps: true)
    }
}

enum AtlasWindows {
    static let mainID = "main"

    /// The app's own windows, shown or minimized; not the menu bar item's panel.
    @MainActor static var open: [NSWindow] {
        NSApp.windows.filter { ($0.isVisible || $0.isMiniaturized) && $0.canBecomeMain && !($0 is NSPanel) }
    }
}

/// The app's mark for the menu bar: one color, so macOS tints it for a light or dark bar.
enum MenuBarIcon {
    static let image: NSImage = {
        // The favicon's geometry (site/favicon.svg), cropped to the mark: 45.5 x 45.5 units
        let side: CGFloat = 16
        let unit = side / 45.5
        let image = NSImage(size: NSSize(width: side, height: side), flipped: true) { _ in
            func point(_ x: CGFloat, _ y: CGFloat) -> NSPoint {
                NSPoint(x: (x - 10) * unit, y: (y - 9) * unit)
            }
            func disc(_ center: NSPoint, _ radius: CGFloat) -> NSBezierPath {
                let r = radius * unit
                return NSBezierPath(ovalIn: NSRect(x: center.x - r, y: center.y - r, width: r * 2, height: r * 2))
            }
            let hub = point(20.5, 42.5)
            let recorded = point(33.5, 19)
            let likely = point(46.5, 38.5)
            NSColor.black.set()
            for end in [recorded, likely] {
                let link = NSBezierPath()
                link.move(to: hub)
                link.line(to: end)
                link.lineWidth = 5 * unit
                link.stroke()
            }
            disc(hub, 8.75).fill()
            disc(recorded, 7.25).fill()
            disc(likely, 7).fill()
            // The hollow node: a file whose link is only likely
            NSGraphicsContext.current?.compositingOperation = .destinationOut
            disc(likely, 3).fill()
            return true
        }
        image.isTemplate = true
        image.accessibilityDescription = "Artifact Atlas"
        return image
    }()
}
