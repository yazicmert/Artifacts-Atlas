import SwiftUI
import AppKit
import WebKit
import UniformTypeIdentifiers
import ArtifactAtlasCore

@main
struct ArtifactAtlasMain {
    static func main() {
        if CommandLine.arguments.contains("--verify-workflow") {
            let exitCode = PackagedAppSelfVerifier.runFullWorkflowVerification()
            exit(exitCode)
        } else {
            ArtifactAtlasDesktopApp.main()
        }
    }
}

@MainActor
final class AtlasAppDelegate: NSObject, NSApplicationDelegate {
    let backendManager = BackendProcessManager()
    /// Starting and stopping the backend never overlap: a window opened from the menu bar right
    /// after the last one closed waits for the old backend to be gone.
    let backendQueue = DispatchQueue(label: "ArtifactAtlas.backend", qos: .userInitiated)
    let dockMenu = DockMenuController()
    private(set) lazy var summaryRefresh = SummaryRefresh(dataDirectory: backendManager.dataDirectoryURL)

    func applicationDockMenu(_ sender: NSApplication) -> NSMenu? {
        // Without a window there is nothing to take an action; clicking the icon opens one
        AtlasWindows.open.isEmpty ? nil : dockMenu.makeMenu()
    }

    func applicationWillTerminate(_ notification: Notification) {
        // The windows go first, so quitting looks instant while the backend stops behind them
        for window in NSApp.windows {
            window.orderOut(nil)
        }
        summaryRefresh.stop()
        backendManager.stop()
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
        // With the menu bar summary on, the app stays there
        return !MenuBarSetting.isOn
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        if MenuBarSetting.isOn { dockMenu.updateMark.start(from: backendManager.dataDirectoryURL) }
        let center = NotificationCenter.default
        center.addObserver(self, selector: #selector(windowClosed), name: NSWindow.willCloseNotification, object: nil)
        center.addObserver(self, selector: #selector(settingChanged), name: UserDefaults.didChangeNotification, object: nil)
    }

    /// With the menu bar summary on, closing the last window leaves only the menu bar item: no
    /// Dock icon and no backend, so nothing is deleted meanwhile, and nothing scanned unless the
    /// user presses Refresh there or chose a time for it.
    @objc private func windowClosed() {
        // The window that is closing still counts as open until the next turn
        DispatchQueue.main.async {
            guard AtlasWindows.open.isEmpty else { return }
            // What is chosen in the menu bar from now on waits for the next window's page
            self.dockMenu.pageIsGone()
            guard MenuBarSetting.isOn else { return }
            NSApp.setActivationPolicy(.accessory)
            let manager = self.backendManager
            self.backendQueue.async { manager.stop() }
            self.summaryRefresh.windowsAreGone()
        }
    }

    /// The item can also be dragged out of the menu bar, which turns it off: with no window left
    /// the app would keep running unseen.
    @objc private func settingChanged() {
        DispatchQueue.main.async {
            guard !MenuBarSetting.isOn, NSApp.activationPolicy() == .accessory, AtlasWindows.open.isEmpty else { return }
            NSApp.terminate(nil)
        }
    }
}

struct ArtifactAtlasDesktopApp: App {
    @NSApplicationDelegateAdaptor(AtlasAppDelegate.self) private var appDelegate
    @AppStorage(MenuBarSetting.key) private var showMenuBarSummary = false

    var body: some Scene {
        WindowGroup("Artifact Atlas", id: AtlasWindows.mainID) {
            ArtifactAtlasRootView(appDelegate: appDelegate)
                .frame(minWidth: 1120, minHeight: 740)
        }
        .windowStyle(.hiddenTitleBar)
        .commands {
            CommandGroup(after: .newItem) {
                Button("Choose AI Application (.app)…") {
                    NotificationCenter.default.post(name: .atlasChooseApplication, object: nil)
                }
                .keyboardShortcut("o", modifiers: [.command])

                Button("Select Project Workspace Directory…") {
                    NotificationCenter.default.post(name: .atlasChooseWorkspace, object: nil)
                }
                .keyboardShortcut("o", modifiers: [.command, .shift])
            }
        }

        MenuBarExtra(isInserted: $showMenuBarSummary) {
            MenuBarSummaryContent(
                dataDirectory: appDelegate.backendManager.dataDirectoryURL,
                dockMenu: appDelegate.dockMenu,
                updateMark: appDelegate.dockMenu.updateMark,
                refresh: appDelegate.summaryRefresh
            )
        } label: {
            MenuBarLabel(updateMark: appDelegate.dockMenu.updateMark)
        }
        .menuBarExtraStyle(.window)
    }
}

extension Notification.Name {
    static let atlasChooseApplication = Notification.Name("atlasChooseApplication")
    static let atlasChooseWorkspace = Notification.Name("atlasChooseWorkspace")
}

final class WebViewCoordinator: NSObject, WKNavigationDelegate {
    weak var webView: WKWebView?

    /// An item of the Dock menu or the menu bar summary: its window comes to the front and does it.
    func sendShellAction(_ request: ShellRequest) {
        guard let encoded = try? JSONEncoder().encode(request),
              let jsonString = String(data: encoded, encoding: .utf8) else { return }
        if let window = webView?.window {
            if window.isMiniaturized { window.deminiaturize(nil) }
            window.makeKeyAndOrderFront(nil)
        }
        NSApp.activate(ignoringOtherApps: true)
        webView?.evaluateJavaScript("window.handleNativeShellAction && window.handleNativeShellAction(\(jsonString)); null;", completionHandler: nil)
    }

    func sendDroppedAppPath(_ path: String) {
        guard let encoded = try? JSONEncoder().encode(path),
              let jsonString = String(data: encoded, encoding: .utf8) else { return }
        webView?.evaluateJavaScript("window.handleNativeMacOSAppDrop && window.handleNativeMacOSAppDrop(\(jsonString));", completionHandler: nil)
    }

    func sendPickedWorkspacePath(_ path: String) {
        guard let encoded = try? JSONEncoder().encode(path),
              let jsonString = String(data: encoded, encoding: .utf8) else { return }
        webView?.evaluateJavaScript("window.handleNativeMacOSWorkspacePicked && window.handleNativeMacOSWorkspacePicked(\(jsonString));", completionHandler: nil)
    }
}

/// WKWebView takes over drags itself, so a SwiftUI `.onDrop` placed around it never fires and
/// the page only receives a file name without its path. This subclass handles file drops
/// natively and hands the dropped item's path to the page.
final class DropAwareWebView: WKWebView {
    var onFileDrop: ((URL) -> Void)?

    private func droppedFileURL(_ sender: NSDraggingInfo) -> URL? {
        let options: [NSPasteboard.ReadingOptionKey: Any] = [.urlReadingFileURLsOnly: true]
        let urls = sender.draggingPasteboard.readObjects(forClasses: [NSURL.self], options: options) as? [URL]
        return urls?.first
    }

    private func setDropHighlight(_ on: Bool) {
        let call = on ? "add" : "remove"
        evaluateJavaScript("document.getElementById('app-dropzone')?.classList.\(call)('drag-over');", completionHandler: nil)
    }

    override func draggingEntered(_ sender: NSDraggingInfo) -> NSDragOperation {
        guard droppedFileURL(sender) != nil else { return super.draggingEntered(sender) }
        setDropHighlight(true)
        return .copy
    }

    override func draggingUpdated(_ sender: NSDraggingInfo) -> NSDragOperation {
        guard droppedFileURL(sender) != nil else { return super.draggingUpdated(sender) }
        return .copy
    }

    override func draggingExited(_ sender: NSDraggingInfo?) {
        setDropHighlight(false)
        super.draggingExited(sender)
    }

    override func prepareForDragOperation(_ sender: NSDraggingInfo) -> Bool {
        if droppedFileURL(sender) != nil { return true }
        return super.prepareForDragOperation(sender)
    }

    override func performDragOperation(_ sender: NSDraggingInfo) -> Bool {
        guard let url = droppedFileURL(sender) else { return super.performDragOperation(sender) }
        setDropHighlight(false)
        onFileDrop?(url)
        return true
    }
}

struct AtlasWebViewContainer: NSViewRepresentable {
    let url: URL
    let coordinator: WebViewCoordinator
    let dockMenu: DockMenuController

    func makeCoordinator() -> WebViewCoordinator {
        coordinator
    }

    func makeNSView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.preferences.setValue(true, forKey: "developerExtrasEnabled")
        config.userContentController.addScriptMessageHandler(MenuBarBridge(), contentWorld: .page, name: MenuBarBridge.name)
        let dockMenu = self.dockMenu
        config.userContentController.add(DockMenuBridge { dockMenu.heard($0) }, contentWorld: .page, name: DockMenuBridge.name)
        let webView = DropAwareWebView(frame: .zero, configuration: config)
        webView.registerForDraggedTypes([.fileURL])
        let coordinator = context.coordinator
        webView.onFileDrop = { url in
            // The dropped application is only identified by its path; it is never opened or run.
            if url.path.hasSuffix(".app") {
                coordinator.sendDroppedAppPath(url.path)
            } else {
                coordinator.sendPickedWorkspacePath(url.path)
            }
        }
        webView.navigationDelegate = context.coordinator
        context.coordinator.webView = webView
        // The newest window takes the Dock menu's items
        dockMenu.pageIsGone()
        dockMenu.perform = { [weak coordinator] request in coordinator?.sendShellAction(request) }
        webView.load(URLRequest(url: url))
        return webView
    }

    func updateNSView(_ nsView: WKWebView, context: Context) {}
}

/// The page's surface (`--surface` in src/ui/public/styles.css), light or dark as the system is.
enum WindowSurface {
    static let color = NSColor(name: nil) { appearance in
        appearance.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua
            ? NSColor(srgbRed: 26 / 255, green: 26 / 255, blue: 25 / 255, alpha: 1)
            : NSColor(srgbRed: 252 / 255, green: 252 / 255, blue: 251 / 255, alpha: 1)
    }
}

struct ArtifactAtlasRootView: View {
    let appDelegate: AtlasAppDelegate
    private var backendManager: BackendProcessManager { appDelegate.backendManager }

    @State private var webURL: URL?
    @State private var startupError: String?
    @State private var isDropTargeted: Bool = false
    @State private var coordinator = WebViewCoordinator()

    var body: some View {
        ZStack {
            if let url = webURL {
                AtlasWebViewContainer(url: url, coordinator: coordinator, dockMenu: appDelegate.dockMenu)
                    .id(url)
                    .overlay(
                        RoundedRectangle(cornerRadius: 10)
                            .stroke(isDropTargeted ? Color.accentColor : Color.clear, lineWidth: 3)
                            .padding(4)
                    )
                    .onDrop(of: [.fileURL], isTargeted: $isDropTargeted) { providers in
                        handleNativeDrop(providers: providers)
                    }
            } else if let error = startupError {
                VStack(spacing: 16) {
                    Image(systemName: "exclamationmark.triangle.fill")
                        .font(.system(size: 40))
                        .foregroundStyle(.orange)
                    Text("Artifact Atlas Engine Startup Error")
                        .font(.title3.bold())
                    Text(error)
                        .font(.callout.monospaced())
                        .foregroundStyle(.secondary)
                        .multilineTextAlignment(.center)
                        .frame(maxWidth: 560)
                    Button("Retry Launch") {
                        startupError = nil
                        launchBackend()
                    }
                    .buttonStyle(.borderedProminent)
                }
                .padding(32)
            } else {
                VStack(spacing: 14) {
                    ProgressView()
                        .controlSize(.large)
                    Text("Starting Artifact Atlas Local Provenance Engine…")
                        .font(.headline)
                    Text("Initializing loopback service and SQLite index.")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
                .padding(32)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        // The row of the window's own buttons has the page's color, so the two read as one header
        .background(Color(nsColor: WindowSurface.color), ignoresSafeAreaEdges: .all)
        .onAppear {
            // Back in the Dock when it was only in the menu bar
            NSApp.setActivationPolicy(.regular)
            appDelegate.summaryRefresh.stop()
            launchBackend()
        }
        .onReceive(NotificationCenter.default.publisher(for: .atlasChooseApplication)) { _ in
            presentNativeAppPicker()
        }
        .onReceive(NotificationCenter.default.publisher(for: .atlasChooseWorkspace)) { _ in
            presentNativeWorkspacePicker()
        }
    }

    private func launchBackend() {
        let backendManager = self.backendManager
        appDelegate.backendQueue.async {
            do {
                _ = try backendManager.start()
                let authURL = backendManager.authenticatedWebURL
                DispatchQueue.main.async {
                    self.webURL = authURL
                }
            } catch {
                DispatchQueue.main.async {
                    self.startupError = error.localizedDescription
                }
            }
        }
    }

    private func handleNativeDrop(providers: [NSItemProvider]) -> Bool {
        guard let provider = providers.first else { return false }
        provider.loadItem(forTypeIdentifier: UTType.fileURL.identifier, options: nil) { item, _ in
            let fileURL: URL?
            if let data = item as? Data {
                fileURL = URL(dataRepresentation: data, relativeTo: nil)
            } else if let url = item as? URL {
                fileURL = url
            } else {
                fileURL = nil
            }
            guard let resolved = fileURL else { return }
            DispatchQueue.main.async {
                if resolved.path.hasSuffix(".app") {
                    coordinator.sendDroppedAppPath(resolved.path)
                } else {
                    coordinator.sendPickedWorkspacePath(resolved.path)
                }
            }
        }
        return true
    }

    private func presentNativeAppPicker() {
        let panel = NSOpenPanel()
        panel.title = "Choose an AI Application (.app)"
        panel.allowedContentTypes = [.applicationBundle]
        panel.allowsMultipleSelection = false
        panel.canChooseDirectories = true
        panel.canChooseFiles = true
        if panel.runModal() == .OK, let url = panel.url {
            coordinator.sendDroppedAppPath(url.path)
        }
    }

    private func presentNativeWorkspacePicker() {
        let panel = NSOpenPanel()
        panel.title = "Select Project Workspace Directory"
        panel.allowsMultipleSelection = false
        panel.canChooseDirectories = true
        panel.canChooseFiles = false
        if panel.runModal() == .OK, let url = panel.url {
            coordinator.sendPickedWorkspacePath(url.path)
        }
    }
}

/// Executes an automated end-to-end verification of the packaged `.app` bundle
/// against an isolated temporary sandbox (Requirement 17 & 18).
enum PackagedAppSelfVerifier {
    static func runFullWorkflowVerification() -> Int32 {
        let fm = FileManager.default
        let tempSandbox = fm.temporaryDirectory.appendingPathComponent("artifact-atlas-app-verify-\(UUID().uuidString)")
        defer {
            try? fm.removeItem(at: tempSandbox)
        }

        let manager = BackendProcessManager(dataDirectoryURL: tempSandbox)
        do {
            print("[Verify 1/6] Launching bundled Node.js backend from ArtifactAtlas.app...")
            let ready = try manager.start(timeoutSeconds: 20.0)
            let childPid = ready.pid
            print("   -> Loopback server ready at \(ready.url) (PID \(childPid))")

            let baseURL = URL(string: ready.url)!
            let token = manager.apiToken

            // Verify unauthenticated request is rejected with 401
            let (_, unauthResp) = try performRequest(url: baseURL.appendingPathComponent("api/bootstrap"), method: "GET", token: nil, body: nil)
            guard unauthResp.statusCode == 401 else {
                print("ERROR: Expected 401 for unauthenticated /api/bootstrap request, got \(unauthResp.statusCode)")
                manager.stop()
                return 1
            }
            print("   -> Confirmed local API token protection (unauthenticated request blocked with HTTP 401)")

            // 1. Bootstrap and find demo Claude.app
            let (bootData, _) = try performRequest(url: baseURL.appendingPathComponent("api/bootstrap"), method: "GET", token: token, body: nil)
            guard let bootJson = try JSONSerialization.jsonObject(with: bootData) as? [String: Any],
                  let bundles = bootJson["availableBundles"] as? [[String: Any]],
                  let claudeBundle = bundles.first(where: { ($0["name"] as? String) == "Claude Code" }),
                  let claudePath = claudeBundle["bundlePath"] as? String else {
                print("ERROR: Could not locate Claude.app fixture in bootstrap response")
                manager.stop()
                return 1
            }

            // 2. Drop / Identify Claude.app
            print("[Verify 2/6] Identifying dropped Claude.app bundle without executing binary...")
            let (idData, _) = try performRequest(
                url: baseURL.appendingPathComponent("api/app/identify"),
                method: "POST",
                token: token,
                body: ["bundlePath": claudePath]
            )
            guard let idJson = try JSONSerialization.jsonObject(with: idData) as? [String: Any],
                  let appObj = idJson["application"] as? [String: Any],
                  (appObj["bundleId"] as? String) == "com.anthropic.claudefordesktop" else {
                print("ERROR: Application identification failed")
                manager.stop()
                return 1
            }
            print("   -> Identified \(appObj["name"] ?? "") (\(appObj["bundleId"] ?? ""))")

            // 3. Scan & Open the Map
            print("[Verify 3/6] Running permission-aware scan & opening the map...")
            let (scanData, _) = try performRequest(
                url: baseURL.appendingPathComponent("api/scan/start"),
                method: "POST",
                token: token,
                body: ["bundlePath": claudePath]
            )
            guard let scanJson = try JSONSerialization.jsonObject(with: scanData) as? [String: Any],
                  let stateObj = scanJson["state"] as? [String: Any],
                  let graphObj = stateObj["graph"] as? [String: Any],
                  let statsObj = graphObj["stats"] as? [String: Any],
                  let artifactCount = statsObj["artifactCount"] as? Int, artifactCount > 0 else {
                print("ERROR: Scan failed")
                manager.stop()
                return 1
            }
            let (mapData, _) = try performRequest(
                url: baseURL.appendingPathComponent("api/map/level"),
                method: "POST",
                token: token,
                body: ["levelId": "root"]
            )
            guard let mapJson = try JSONSerialization.jsonObject(with: mapData) as? [String: Any],
                  let levelObj = mapJson["level"] as? [String: Any],
                  let marks = levelObj["nodes"] as? [[String: Any]], marks.count > 1 else {
                print("ERROR: The map has no marks")
                manager.stop()
                return 1
            }
            print("   -> Indexed \(artifactCount) artifacts, \(marks.count) marks on the map")

            // 4. Inspect Provenance
            print("[Verify 4/6] Tracing provenance paths for low-risk artifact...")
            // The file list stays in the backend; ask it which files are safe to remove.
            let (safeData, _) = try performRequest(
                url: baseURL.appendingPathComponent("api/selection/resolve"),
                method: "POST",
                token: token,
                body: ["kind": "safe"]
            )
            guard let safeJson = try JSONSerialization.jsonObject(with: safeData) as? [String: Any],
                  let safeIds = safeJson["artifactIds"] as? [String],
                  let lowRiskId = safeIds.first else {
                print("ERROR: No LOW risk artifact found")
                manager.stop()
                return 1
            }
            let (traceData, _) = try performRequest(
                url: baseURL.appendingPathComponent("api/graph/trace"),
                method: "POST",
                token: token,
                body: ["nodeId": lowRiskId]
            )
            guard let traceJson = try JSONSerialization.jsonObject(with: traceData) as? [String: Any],
                  let traceObj = traceJson["trace"] as? [String: Any],
                  let hops = traceObj["provenanceHops"] as? [[String: Any]],
                  !hops.isEmpty else {
                print("ERROR: Provenance trace returned no hops")
                manager.stop()
                return 1
            }
            print("   -> Provenance traced across \(hops.count) hop(s)")

            // 5. Review Cleanup & Move to Quarantine
            print("[Verify 5/6] Reviewing cleanup and quarantining test artifact...")
            let (revData, _) = try performRequest(
                url: baseURL.appendingPathComponent("api/cleanup/review"),
                method: "POST",
                token: token,
                body: ["artifactIds": [lowRiskId]]
            )
            guard let revJson = try JSONSerialization.jsonObject(with: revData) as? [String: Any],
                  let reviewObj = revJson["review"] as? [String: Any],
                  let confirmToken = reviewObj["confirmationToken"] as? String else {
                print("ERROR: Cleanup review failed to produce confirmationToken")
                manager.stop()
                return 1
            }

            let (quarData, _) = try performRequest(
                url: baseURL.appendingPathComponent("api/cleanup/quarantine"),
                method: "POST",
                token: token,
                body: [
                    "artifactIds": [lowRiskId],
                    "confirmationToken": confirmToken
                ]
            )
            guard let quarJson = try JSONSerialization.jsonObject(with: quarData) as? [String: Any],
                  let qEntries = quarJson["quarantinedEntries"] as? [[String: Any]],
                  let firstEntry = qEntries.first,
                  let entryId = firstEntry["id"] as? String else {
                print("ERROR: Quarantine execution failed")
                manager.stop()
                return 1
            }
            print("   -> Quarantined entry \(entryId)")

            // 6. Restore from Quarantine
            print("[Verify 6/6] Restoring quarantined artifact and shutting down backend...")
            let (restData, _) = try performRequest(
                url: baseURL.appendingPathComponent("api/cleanup/restore"),
                method: "POST",
                token: token,
                body: [
                    "entryId": entryId,
                    "conflictStrategy": "FAIL_IF_EXISTS"
                ]
            )
            guard let restJson = try JSONSerialization.jsonObject(with: restData) as? [String: Any],
                  (restJson["restored"] as? Bool) == true else {
                print("ERROR: Restore failed")
                manager.stop()
                return 1
            }
            print("   -> Restored to \(restJson["restoredToPath"] ?? "")")

            // Stop backend and verify child process is terminated
            manager.stop()
            Thread.sleep(forTimeInterval: 0.25)
            if kill(childPid, 0) == 0 {
                print("ERROR: Child backend process \(childPid) still alive after stop()")
                return 1
            }
            print("   -> Confirmed child backend process \(childPid) terminated cleanly.")
            print("PACKAGED_APP_WORKFLOW_VERIFIED: OK")
            return 0
        } catch {
            print("ERROR: \(error.localizedDescription)")
            manager.stop()
            return 1
        }
    }

    private static func performRequest(
        url: URL,
        method: String,
        token: String?,
        body: [String: Any]?
    ) throws -> (Data, HTTPURLResponse) {
        var req = URLRequest(url: url)
        req.httpMethod = method
        if let token {
            req.setValue(token, forHTTPHeaderField: "X-Atlas-Token")
        }
        if let body {
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            req.httpBody = try JSONSerialization.data(withJSONObject: body)
        }

        let sem = DispatchSemaphore(value: 0)
        var outData: Data?
        var outResp: HTTPURLResponse?
        var outErr: Error?

        URLSession.shared.dataTask(with: req) { data, resp, err in
            outData = data
            outResp = resp as? HTTPURLResponse
            outErr = err
            sem.signal()
        }.resume()

        sem.wait()
        if let outErr { throw outErr }
        guard let d = outData, let r = outResp else {
            throw NSError(domain: "VerifyHTTP", code: -1)
        }
        return (d, r)
    }
}
