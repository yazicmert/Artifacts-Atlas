import AppKit
import WebKit

/// What the window says the Dock menu has to offer (src/ui/shell-bridge.js): app names, a running
/// scan, a new version and the Quarantine's size. Kept in memory only, and only while the app runs.
struct DockMenuState: Equatable {
    var recent: [String] = []
    var scanning: String?
    var update: String?
    var quarantine: String?

    init() {}

    init(message: [String: Any]) {
        recent = ((message["recent"] as? [Any]) ?? []).compactMap { $0 as? String }.filter { !$0.isEmpty }.prefix(3).map { $0 }
        scanning = message["scanning"] as? String
        update = message["update"] as? String
        quarantine = message["quarantine"] as? String
    }
}

/// Takes the state from the window. Only the app's own page is heard.
@MainActor
final class DockMenuBridge: NSObject, WKScriptMessageHandler {
    nonisolated static let name = "atlasDock"
    private let onState: (DockMenuState) -> Void

    init(onState: @escaping (DockMenuState) -> Void) {
        self.onState = onState
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame, message.frameInfo.securityOrigin.host == "127.0.0.1",
              let body = message.body as? [String: Any] else { return }
        onState(DockMenuState(message: body))
    }
}

/// The Dock icon's menu. macOS adds the window list, Options, Hide and Quit below it. An item does
/// what the window's own button does, in the window and with the same questions.
@MainActor
final class DockMenuController: NSObject {
    private(set) var state = DockMenuState()
    let updateMark = UpdateMark()
    /// Hands an action to the newest window.
    var perform: ((_ action: String, _ name: String) -> Void)?
    private var isPageReady = false
    private var waiting: (action: String, name: String, since: Date)?

    /// A window's page starts to load; what is asked meanwhile waits for it.
    func pageIsLoading() {
        isPageReady = false
    }

    /// The page tells its state once it can take an action, and at every change.
    func heard(_ next: DockMenuState) {
        state = next
        updateMark.show(next.update)
        isPageReady = true
        guard let asked = waiting else { return }
        waiting = nil
        if Date().timeIntervalSince(asked.since) < 60 { perform?(asked.action, asked.name) }
    }

    /// Does it in the window now, or as soon as the one being opened is ready.
    func ask(_ action: String, name: String = "") {
        if isPageReady && !AtlasWindows.open.isEmpty {
            perform?(action, name)
        } else {
            waiting = (action, name, Date())
        }
    }

    func makeMenu() -> NSMenu {
        let menu = NSMenu()
        menu.autoenablesItems = false
        if let scanning = state.scanning {
            menu.addItem(note("Scanning \(scanning)…"))
        } else {
            for name in state.recent {
                menu.addItem(item("Scan \(name) Again", action: "scan-app", name: name, symbol: "arrow.clockwise"))
            }
            menu.addItem(item("Scan an App…", action: "scan", symbol: "magnifyingglass"))
        }
        menu.addItem(.separator())
        menu.addItem(item("Wrapped", action: "wrapped", symbol: "sparkles", enabled: state.scanning == nil))
        let held = state.quarantine.map { " (\($0))" } ?? ""
        menu.addItem(item("Quarantine\(held)", action: "quarantine", symbol: "archivebox", enabled: state.scanning == nil))
        menu.addItem(.separator())
        menu.addItem(item(state.update.map { "Update to \($0)…" } ?? "Check for Updates", action: "update", symbol: "arrow.down.circle"))
        menu.addItem(item("Settings…", action: "settings", symbol: "gearshape"))
        return menu
    }

    private func note(_ title: String) -> NSMenuItem {
        let entry = NSMenuItem(title: title, action: nil, keyEquivalent: "")
        entry.isEnabled = false
        return entry
    }

    private func item(_ title: String, action: String, name: String = "", symbol: String, enabled: Bool = true) -> NSMenuItem {
        let entry = NSMenuItem(title: title, action: #selector(chosen(_:)), keyEquivalent: "")
        entry.target = self
        entry.isEnabled = enabled
        entry.representedObject = [action, name]
        entry.image = NSImage(systemSymbolName: symbol, accessibilityDescription: nil)
        return entry
    }

    @objc private func chosen(_ sender: NSMenuItem) {
        guard let choice = sender.representedObject as? [String], choice.count == 2 else { return }
        ask(choice[0], name: choice[1])
    }
}
