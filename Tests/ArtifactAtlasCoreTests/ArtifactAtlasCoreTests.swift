import XCTest
import AppKit
import SwiftUI
@testable import ArtifactAtlasCore

final class ArtifactAtlasCoreTests: XCTestCase {
    func testTranslocationOriginalIsOnlyLookedUpForATranslocatedCopy() {
        // A copy that runs where it is has no other place to update
        XCTAssertNil(AppTranslocation.originalBundlePath(for: URL(fileURLWithPath: "/Applications/ArtifactAtlas.app")))
        XCTAssertNil(AppTranslocation.originalBundlePath(for: URL(fileURLWithPath: "/Volumes/Artifact Atlas/ArtifactAtlas.app")))
        // A path that only looks translocated is not one the system knows: no original is given
        XCTAssertNil(AppTranslocation.originalBundlePath(for: URL(fileURLWithPath: "/private/var/folders/xx/T/AppTranslocation/NOT-A-MOUNT/d/ArtifactAtlas.app")))
    }

    private static let menuSummaryJSON = """
    {"version":1,"updatedAt":"2026-01-10T12:00:00.000Z","moreApps":0,
     "apps":[
       {"name":"Claude Code","scannedAt":"2026-01-08T12:00:00.000Z","bytes":53687091200,"deltaBytes":3221225472,"removableBytes":4294967296,
        "history":[{"at":"2026-01-01T12:00:00.000Z","bytes":41875931136},{"at":"2026-01-05T12:00:00.000Z","bytes":50465865728},{"at":"2026-01-08T12:00:00.000Z","bytes":53687091200}]},
       {"name":"Codex","scannedAt":"2026-01-10T11:59:40.000Z","bytes":2147483648,"deltaBytes":null,"removableBytes":null,"history":[{"at":"2026-01-10T11:59:40.000Z","bytes":2147483648}]}],
     "quarantine":{"heldBytes":1073741824,"heldCount":12,"readyBytes":0,"scheduledBytes":536870912,"nextDueAt":"2026-01-15T12:00:00.000Z"}}
    """

    func testMenuSummaryReadsTheBackendsFileAndSaysOnlyWhatItHolds() throws {
        let summary = try XCTUnwrap(MenuSummary.decode(Data(Self.menuSummaryJSON.utf8)))
        let now = try XCTUnwrap(MenuSummary.date("2026-01-10T12:00:00.000Z"))
        XCTAssertEqual(summary.apps.count, 2)
        XCTAssertEqual(MenuSummaryText.change(summary.apps[0]), "+3 GB")
        XCTAssertNil(MenuSummaryText.change(summary.apps[1]))
        XCTAssertEqual(MenuSummaryText.scanned(summary.apps[0], now: now), "Scanned 2 days ago")
        XCTAssertEqual(MenuSummaryText.scanned(summary.apps[1], now: now), "Scanned just now")
        XCTAssertEqual(MenuSummaryText.nextDeletion(summary.quarantine, now: now), "512 MB scheduled, next Jan 15")
        let late = try XCTUnwrap(MenuSummary.date("2026-01-16T12:00:00.000Z"))
        XCTAssertEqual(MenuSummaryText.nextDeletion(summary.quarantine, now: late), "512 MB due when you open Artifact Atlas")
        // A file of another version, or half a file, shows nothing
        XCTAssertNil(MenuSummary.decode(Data(Self.menuSummaryJSON.replacingOccurrences(of: "\"version\":1", with: "\"version\":2").utf8)))
        XCTAssertNil(MenuSummary.decode(Data("{\"version\":1".utf8)))
        XCTAssertNil(MenuSummary.load(from: FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)))
    }

    private static let mb: Int64 = 1024 * 1024
    private static let gb: Int64 = 1024 * 1024 * 1024

    private static func app(_ name: String, _ history: [Int64], removable: Int64? = nil, bundleId: String? = nil, logo: String? = nil) -> MenuSummary.ScannedApp {
        let last = history[history.count - 1]
        return MenuSummary.ScannedApp(
            name: name,
            bundleId: bundleId,
            icon: nil,
            logo: logo,
            scannedAt: "2026-01-10T10:00:00.000Z",
            bytes: last,
            deltaBytes: history.count > 1 ? last - history[history.count - 2] : nil,
            removableBytes: removable,
            history: history.map { MenuSummary.Point(at: "2026-01-10T10:00:00.000Z", bytes: $0) }
        )
    }

    private static func summary(_ apps: [MenuSummary.ScannedApp], more: Int = 0, held: Int64 = 0) -> MenuSummary {
        MenuSummary(
            version: 1,
            updatedAt: "2026-01-10T12:00:00.000Z",
            apps: apps,
            moreApps: more,
            removable: nil,
            quarantine: MenuSummary.Quarantine(
                heldBytes: held,
                heldCount: held > 0 ? 3 : 0,
                readyBytes: held / 2,
                scheduledBytes: held / 4,
                nextDueAt: held > 0 ? "2026-01-15T12:00:00.000Z" : nil
            )
        )
    }

    func testMenuSummaryHeadlineClaimsOnlyWhatIsKnown() throws {
        let one = MenuSummaryText.headline(Self.summary([Self.app("Antigravity", [Self.gb], removable: 2 * Self.gb), Self.app("Claude", [Self.gb])]))
        XCTAssertEqual(one, MenuSummaryText.Headline(isAmount: true, title: "2 GB", detail: "From Antigravity, at its last scan"))
        // Two scans may count the same files
        let two = MenuSummaryText.headline(Self.summary([Self.app("A", [Self.gb], removable: Self.gb), Self.app("B", [Self.gb], removable: Self.gb)]))
        XCTAssertEqual(two.title, "Up to 2 GB")
        XCTAssertEqual(MenuSummaryText.headline(Self.summary([Self.app("Cline", [Self.gb], removable: 0)])).detail, "At the last scan of Cline")
        let unknown = MenuSummaryText.headline(Self.summary([Self.app("A", [Self.gb]), Self.app("B", [Self.gb])]))
        XCTAssertEqual(unknown.title, "2 apps scanned")
        let partly = MenuSummaryText.headline(Self.summary([Self.app("A", [Self.gb], removable: 0), Self.app("B", [Self.gb])]))
        XCTAssertEqual(partly.detail, "In 1 of 2 apps; scan the others again to see")
        // The backend's own numbers count, with the apps past the listed ones
        let written = Self.menuSummaryJSON.replacingOccurrences(
            of: "\"moreApps\":0,",
            with: "\"moreApps\":4,\"removable\":{\"bytes\":5368709120,\"apps\":3,\"onlyApp\":null,\"unknownApps\":1},"
        )
        let decoded = try XCTUnwrap(MenuSummary.decode(Data(written.utf8)))
        XCTAssertEqual(MenuSummaryText.headline(decoded).title, "Up to 5 GB")
    }

    func testMenuSummaryLineAndTextNeverDisagree() {
        // What the text calls little change is drawn flat, for a small and for a large app
        let steady: [[Int64]] = [
            [7 * Self.gb, 7 * Self.gb + Self.mb / 2],
            [64 * Self.gb, 64 * Self.gb + 60 * Self.mb],
            [Self.mb, 2 * Self.mb - 1]
        ]
        for history in steady {
            XCTAssertEqual(MenuSummaryText.change(Self.app("A", history)), "little change")
            let heights = MenuSummaryLine.heights(history)
            XCTAssertLessThan(abs(heights[1] - heights[0]), 0.04)
        }
        XCTAssertEqual(MenuSummaryText.change(Self.app("A", [3 * Self.gb, 2 * Self.gb])), "\u{2212}1 GB")
        XCTAssertEqual(MenuSummaryLine.heights([3 * Self.gb, 2 * Self.gb]), [1, 0])
        XCTAssertEqual(MenuSummaryLine.heights([Self.gb]), [])
    }

    @MainActor func testMenuSummaryShowsRealPictures() throws {
        let data = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: data) }
        let finder = try XCTUnwrap(MenuSummaryPicture.image(for: Self.app("Finder", [1], bundleId: "com.apple.finder"), dataDirectory: data))
        XCTAssertFalse(finder.isTemplate)
        let cline = try XCTUnwrap(MenuSummaryPicture.image(for: Self.app("Cline", [1], logo: "cline"), dataDirectory: data), "a shipped logo")
        XCTAssertTrue(cline.isTemplate)
        XCTAssertGreaterThan(cline.size.width, 0)
        XCTAssertNil(MenuSummaryPicture.image(for: Self.app("A", [1], logo: "../../secret"), dataDirectory: data))
        XCTAssertNil(MenuSummaryPicture.image(for: Self.app("B", [1]), dataDirectory: data))
    }

    /// Draws the summary. With ATLAS_PREVIEW_DIR set (CI), the pictures are kept to be looked at.
    @MainActor func testMenuSummaryDraws() throws {
        let now = try XCTUnwrap(MenuSummary.date("2026-01-10T12:00:00.000Z"))
        let six: [MenuSummary.ScannedApp] = [
            Self.app("Antigravity", [7 * Self.gb, 7 * Self.gb + Self.mb / 2], removable: 2 * Self.gb),
            Self.app("Finder", [56 * Self.gb], bundleId: "com.apple.finder"),
            Self.app("Cline", [284 * Self.mb], logo: "cline"),
            Self.app("ChatGPT", [74 * Self.gb, 62 * Self.gb, 50 * Self.gb, 50 * Self.gb + 512 * Self.mb]),
            Self.app("Claude", [72 * Self.gb, 73 * Self.gb, 66 * Self.gb, 64 * Self.gb]),
            Self.app("Visual Studio Code Insiders", [2 * Self.gb, 1023 * Self.mb], removable: 953 * Self.mb)
        ]
        let states: [(String, MenuSummary?)] = [
            ("two", MenuSummary.decode(Data(Self.menuSummaryJSON.utf8))),
            ("six", Self.summary(six, more: 3, held: Self.gb)),
            ("one", Self.summary([Self.app("Cline", [284 * Self.mb], removable: 0)])),
            ("unknown", Self.summary([Self.app("Cline", [284 * Self.mb])])),
            ("empty", nil)
        ]
        let previews = ProcessInfo.processInfo.environment["ATLAS_PREVIEW_DIR"].map { URL(fileURLWithPath: $0) }
        for (name, shown) in states {
            for scheme in [ColorScheme.dark, .light] {
                let view = MenuSummaryView(summary: shown, now: now, icon: { MenuSummaryPicture.image(for: $0, dataDirectory: FileManager.default.temporaryDirectory) }, onOpen: { _ in }, onQuit: {})
                    .background(scheme == .dark ? Color(white: 0.16) : Color(white: 0.96))
                    .environment(\.colorScheme, scheme)
                let renderer = ImageRenderer(content: view)
                renderer.scale = 2
                let image = try XCTUnwrap(renderer.cgImage)
                XCTAssertEqual(image.width, 744)
                // Fits a 13-inch screen without scrolling, with the most it can show
                XCTAssertLessThan(image.height, 2 * 560, name)
                if let previews {
                    try FileManager.default.createDirectory(at: previews, withIntermediateDirectories: true)
                    let png = try XCTUnwrap(NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:]))
                    try png.write(to: previews.appendingPathComponent("menu-summary-\(name)-\(scheme == .dark ? "dark" : "light").png"))
                }
            }
        }
    }

    func testIdentifyMockClaudeAppBundleWithoutExecuting() throws {
        let tempDir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let bundleURL = tempDir.appendingPathComponent("Claude.app")
        let contentsURL = bundleURL.appendingPathComponent("Contents")
        try FileManager.default.createDirectory(at: contentsURL, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: tempDir) }

        let plist: [String: Any] = [
            "CFBundleDisplayName": "Claude Code",
            "CFBundleIdentifier": "com.anthropic.claudefordesktop",
            "CFBundleShortVersionString": "1.2.4",
            "CFBundleExecutable": "Claude"
        ]
        let plistData = try PropertyListSerialization.data(fromPropertyList: plist, format: .xml, options: 0)
        try plistData.write(to: contentsURL.appendingPathComponent("Info.plist"))

        let platform = MacOSPlatformServices(homeDirectoryURL: tempDir)
        let discovery = MacOSApplicationDiscovery(platformServices: platform)
        let model = try discovery.identifyAppBundle(at: bundleURL)

        XCTAssertEqual(model.name, "Claude Code")
        XCTAssertEqual(model.bundleId, "com.anthropic.claudefordesktop")
        XCTAssertEqual(model.adapterId, "claude-code")
        XCTAssertTrue(model.isSupportedAIApp)
    }

    func testContextualClassifierNeverUsesExtensionAlone() {
        let classifier = MacOSArtifactClassifier()

        // .tmp file inside src/ must NOT be LOW risk
        let (tmpType, tmpRisk, _, _) = classifier.classify(
            path: "/Users/demo/Projects/app/src/draft.tmp",
            hasSharedDependencies: false,
            provenance: .verified
        )
        XCTAssertEqual(tmpType, .tempFile)
        XCTAssertNotEqual(tmpRisk, .low)

        // .tmp file inside dedicated .claude/shell-snapshots/ with no shared deps -> LOW risk
        let (_, safeTmpRisk, _, _) = classifier.classify(
            path: "/Users/demo/.claude/shell-snapshots/snap-1.tmp",
            hasSharedDependencies: false,
            provenance: .inferred
        )
        XCTAssertEqual(safeTmpRisk, .low)

        // Cache container with UNKNOWN provenance must NOT be LOW risk
        let (cacheType, unknownCacheRisk, _, _) = classifier.classify(
            path: "/Users/demo/Library/Caches/com.example.app/blob.bin",
            hasSharedDependencies: false,
            provenance: .unknown
        )
        XCTAssertEqual(cacheType, .regenerableCache)
        XCTAssertNotEqual(unknownCacheRisk, .low)
    }

    func testProtectedPathEnforcement() {
        let tempHome = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let platform = MacOSPlatformServices(homeDirectoryURL: tempHome)

        XCTAssertTrue(platform.isProtectedPath("/System/Library/CoreServices"))
        XCTAssertTrue(platform.isProtectedPath(tempHome.appendingPathComponent(".ssh/id_ed25519").path))
        XCTAssertFalse(platform.isProtectedPath(tempHome.appendingPathComponent("Projects/demo/index.ts").path))
    }

    /// The backend must get an error for what iCloud keeps online, not a download that holds it.
    func testAProcessStartedWithoutDownloadsKeepsThemOff() throws {
        func policyOfAChild() throws -> String {
            let proc = Process()
            proc.executableURL = URL(fileURLWithPath: "/usr/bin/env")
            // 3: dataless files, 0: the whole process
            proc.arguments = ["python3", "-c", "import ctypes; print(ctypes.CDLL(None).getiopolicy_np(3, 0))"]
            let out = Pipe()
            proc.standardOutput = out
            try proc.run()
            proc.waitUntilExit()
            return String(decoding: out.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
                .trimmingCharacters(in: .whitespacesAndNewlines)
        }
        XCTAssertEqual(IOPOL_TYPE_VFS_MATERIALIZE_DATALESS_FILES, 3)
        let before = getiopolicy_np(IOPOL_TYPE_VFS_MATERIALIZE_DATALESS_FILES, IOPOL_SCOPE_PROCESS)
        let child = try DatalessFiles.withoutDownloads { try policyOfAChild() }
        XCTAssertEqual(child, String(IOPOL_MATERIALIZE_DATALESS_FILES_OFF))
        XCTAssertEqual(getiopolicy_np(IOPOL_TYPE_VFS_MATERIALIZE_DATALESS_FILES, IOPOL_SCOPE_PROCESS), before)
    }
}
