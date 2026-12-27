import Foundation

/// Something chosen in the Dock menu or the menu bar summary, as the window's page gets it
/// (`handleShellAction` in src/ui/public/window/shell-menus.js). The page does it like its own button, with
/// every question that button asks.
public struct ShellRequest: Codable, Equatable, Sendable {
    public let action: String
    public let name: String
    /// Tells apart two apps of one name; only the summary knows it
    public let bundleId: String?

    public init(_ action: String, name: String = "", bundleId: String? = nil) {
        self.action = action
        self.name = name
        self.bundleId = bundleId
    }
}

/// What a click in the menu bar summary asks for.
public enum MenuSummaryTarget: Equatable, Sendable {
    case window
    case app(name: String, bundleId: String?)
    /// The same scan, then the list of its new files
    case newFiles(name: String, bundleId: String?)
    case quarantine
    case update

    /// What the window does once it is shown; nil when showing it is all.
    public var request: ShellRequest? {
        switch self {
        case .window: return nil
        case .app(let name, let bundleId): return ShellRequest("scan-app", name: name, bundleId: bundleId)
        case .newFiles(let name, let bundleId): return ShellRequest("new-files", name: name, bundleId: bundleId)
        case .quarantine: return ShellRequest("quarantine")
        case .update: return ShellRequest("update")
        }
    }
}

/// Keeps what was chosen until a page can take it: with no window open, the window, the backend
/// and the page all have to start first. Only the last choice is kept, for a minute.
public struct ShellRequestQueue: Sendable {
    private var isPageReady = false
    private var waiting: (request: ShellRequest, since: Date)?

    public init() {}

    /// The page is loading, or the last window was closed.
    public mutating func pageIsGone() {
        isPageReady = false
    }

    /// The page can take an action: what it has to do now, if something waited for it.
    public mutating func pageIsReady(now: Date = Date()) -> ShellRequest? {
        isPageReady = true
        guard let asked = waiting else { return nil }
        waiting = nil
        return now.timeIntervalSince(asked.since) < 60 ? asked.request : nil
    }

    /// The request, to be done now, or nil when it waits for a page.
    public mutating func ask(_ request: ShellRequest, hasWindow: Bool, now: Date = Date()) -> ShellRequest? {
        if isPageReady && hasWindow { return request }
        waiting = (request, now)
        return nil
    }
}
