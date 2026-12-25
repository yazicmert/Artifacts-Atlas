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

/// Has the numbers looked at again while no window is open: when the user presses Refresh, and as
/// often as they chose in Settings (never, until they do). It also keeps the look at which app is
/// at work going, while the user has that on.
@MainActor
final class SummaryRefresh: ObservableObject {
    @Published private(set) var isRunning = false
    /// No window and no backend: a window has buttons of its own
    @Published private(set) var isOffered = false
    private let dataDirectory: URL
    private var check: SummaryWork?
    private var live: SummaryWork?
    /// One that cannot be kept running is not started for ever
    private var liveStarts = 0
    private var liveStartedAt: Date?
    private var startedAt: Date?
    private var timer: Timer?

    init(dataDirectory: URL) {
        self.dataDirectory = dataDirectory
    }

    func windowsAreGone() {
        isOffered = true
        timer?.invalidate()
        let timer = Timer(timeInterval: 60, repeats: true) { [weak self] _ in
            Task { @MainActor in
                self?.startIfDue()
                self?.startLive()
            }
        }
        timer.tolerance = 20
        RunLoop.main.add(timer, forMode: .common)
        self.timer = timer
        liveStarts = 0
        // The window's backend has written its last by then
        Task { @MainActor [weak self] in
            try? await Task.sleep(nanoseconds: 2_000_000_000)
            self?.startLive()
        }
    }

    /// The window scans for itself.
    func stop() {
        isOffered = false
        timer?.invalidate()
        timer = nil
        check?.stop()
        check = nil
        isRunning = false
        live?.stop()
        live = nil
    }

    private func startLive() {
        guard isOffered, live == nil, liveStarts < 5, MenuBarSetting.isOn, MenuSummary.load(from: dataDirectory)?.live == true else { return }
        liveStarts += 1
        let started = Date()
        liveStartedAt = started
        live = try? SummaryWork(.live, dataDirectoryURL: dataDirectory) { [weak self] in
            Task { @MainActor in
                // One that was stopped may end after the next has begun
                guard let self, self.liveStartedAt == started else { return }
                self.live = nil
            }
        }
    }

    private func startIfDue() {
        guard let due = MenuSummary.load(from: dataDirectory)?.check, due.isDue(startedAt: startedAt, now: Date()) else { return }
        start()
    }

    func start() {
        guard isOffered, check == nil, MenuBarSetting.isOn else { return }
        let started = Date()
        startedAt = started
        // The summary keeps its numbers when it cannot be started
        check = try? SummaryWork(.check, dataDirectoryURL: dataDirectory) { [weak self] in
            Task { @MainActor in self?.ended(started) }
        }
        isRunning = check != nil
    }

    private func ended(_ started: Date) {
        // One that was stopped may end after the next has begun
        guard started == startedAt, check != nil else { return }
        check = nil
        isRunning = false
    }
}

/// The content of the menu bar item. It reads the numbers each time it is opened, and which app is
/// at work every two seconds while it is on the screen.
@MainActor
struct MenuBarSummaryContent: View {
    let dataDirectory: URL
    let dockMenu: DockMenuController
    @ObservedObject var updateMark: UpdateMark
    @ObservedObject var refresh: SummaryRefresh
    @Environment(\.openWindow) private var openWindow
    @State private var summary: MenuSummary?
    @State private var live: LiveActivity?
    @State private var readAt = Date()
    @State private var panel = PanelWindow()
    private let tick = Timer.publish(every: 2, tolerance: 0.5, on: .main, in: .common).autoconnect()

    var body: some View {
        MenuSummaryView(
            summary: summary,
            live: live,
            now: readAt,
            update: updateMark.version,
            isRefreshing: refresh.isOffered ? refresh.isRunning : nil,
            icon: { MenuSummaryPicture.image(for: $0, dataDirectory: dataDirectory) },
            onOpen: { target in
                open()
                if let request = target.request { dockMenu.ask(request) }
            },
            onRefresh: { refresh.start() },
            onQuit: { NSApp.terminate(nil) }
        )
        .background(PanelWindowReader(panel: panel))
        .onAppear(perform: read)
        .onReceive(tick) { _ in
            guard summary?.live == true, panel.view?.window?.isVisible == true else { return }
            readLive()
        }
        .onReceive(refresh.$isRunning.dropFirst()) { _ in read() }
        .onReceive(NotificationCenter.default.publisher(for: NSWindow.didBecomeKeyNotification)) { _ in read() }
    }

    private func read() {
        summary = MenuSummary.load(from: dataDirectory)
        readLive()
    }

    private func readLive() {
        readAt = Date()
        live = summary?.live == true ? LiveActivity.load(from: dataDirectory, now: readAt) : nil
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

/// The panel's window, which SwiftUI keeps after it is closed: nothing is read for one nobody sees.
@MainActor
private final class PanelWindow {
    weak var view: NSView?
}

private struct PanelWindowReader: NSViewRepresentable {
    let panel: PanelWindow

    func makeNSView(context: Context) -> NSView {
        let view = NSView()
        panel.view = view
        return view
    }

    func updateNSView(_ view: NSView, context: Context) {}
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
