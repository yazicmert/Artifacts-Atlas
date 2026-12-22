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
    @ObservedObject var updateMark: UpdateMark
    @Environment(\.openWindow) private var openWindow
    @State private var summary: MenuSummary?
    @State private var readAt = Date()

    var body: some View {
        MenuSummaryView(
            summary: summary,
            now: readAt,
            update: updateMark.version,
            icon: { MenuSummaryPicture.image(for: $0, dataDirectory: dataDirectory) },
            onOpen: { target in
                open()
                if target == .quarantine { dockMenu.ask("quarantine") }
                if target == .update { dockMenu.ask("update") }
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

/// The newer version of Artifact Atlas that is known, for the mark on the app's icons. The backend
/// finds it (src/platform/update-check.js) and the window says it; nothing here asks the network.
/// It stays while no window is open, and is never this copy's own version or an older one.
@MainActor
final class UpdateMark: ObservableObject {
    @Published private(set) var version: String?

    /// What an earlier run found, until the window has said what is known now.
    func start(from dataDirectory: URL) {
        show(MenuSummary.load(from: dataDirectory)?.update)
    }

    /// Nil when there is none, or when the user turned the check off.
    func show(_ found: String?) {
        let running = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String
        let newer = AppVersion.newer(found, than: running)
        if newer != version { version = newer }
        // Set each time: the Dock icon goes and comes back with the window
        NSApp.dockTile.badgeLabel = newer == nil ? nil : "1"
    }
}

/// The menu bar item's icon, with a dot while a newer version is known.
@MainActor
struct MenuBarLabel: View {
    @ObservedObject var updateMark: UpdateMark

    var body: some View {
        let isMarked = updateMark.version != nil
        Image(nsImage: MenuBarIcon.image(marked: isMarked))
            .accessibilityLabel(MenuBarIcon.label(marked: isMarked))
    }
}

enum AtlasWindows {
    static let mainID = "main"

    /// The app's own windows, shown or minimized; not the menu bar item's panel.
    @MainActor static var open: [NSWindow] {
        NSApp.windows.filter { ($0.isVisible || $0.isMiniaturized) && $0.canBecomeMain && !($0 is NSPanel) }
    }
}
