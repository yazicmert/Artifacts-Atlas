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
        XCTAssertEqual(MenuSummaryText.change(summary.apps[0]), "3 GB more than the scan before")
        XCTAssertNil(MenuSummaryText.change(summary.apps[1]))
        XCTAssertEqual(MenuSummaryText.scanned(summary.apps[0], now: now), "Scanned 2 days ago")
        XCTAssertEqual(MenuSummaryText.scanned(summary.apps[1], now: now), "Scanned just now")
        XCTAssertEqual(MenuSummaryText.nextDeletion(summary.quarantine, now: now), "512 MB scheduled for deletion, next on Jan 15")
        let late = try XCTUnwrap(MenuSummary.date("2026-01-16T12:00:00.000Z"))
        XCTAssertEqual(MenuSummaryText.nextDeletion(summary.quarantine, now: late), "512 MB is due: deleted when you open Artifact Atlas")
        // A file of another version, or half a file, shows nothing
        XCTAssertNil(MenuSummary.decode(Data(Self.menuSummaryJSON.replacingOccurrences(of: "\"version\":1", with: "\"version\":2").utf8)))
        XCTAssertNil(MenuSummary.decode(Data("{\"version\":1".utf8)))
        XCTAssertNil(MenuSummary.load(from: FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)))
    }

    /// Draws the summary. With ATLAS_PREVIEW_DIR set (CI), the pictures are kept to be looked at.
    @MainActor func testMenuSummaryDraws() throws {
        let summary = MenuSummary.decode(Data(Self.menuSummaryJSON.utf8))
        let now = try XCTUnwrap(MenuSummary.date("2026-01-10T12:00:00.000Z"))
        let previews = ProcessInfo.processInfo.environment["ATLAS_PREVIEW_DIR"].map { URL(fileURLWithPath: $0) }
        for (name, shown, scheme) in [("dark", summary, ColorScheme.dark), ("light", summary, .light), ("empty", nil, .dark)] {
            let view = MenuSummaryView(summary: shown, now: now, onOpen: {}, onQuit: {})
                .background(scheme == .dark ? Color(white: 0.16) : Color(white: 0.96))
                .environment(\.colorScheme, scheme)
            let renderer = ImageRenderer(content: view)
            renderer.scale = 2
            let image = try XCTUnwrap(renderer.cgImage)
            XCTAssertEqual(image.width, 640)
            if let previews {
                try FileManager.default.createDirectory(at: previews, withIntermediateDirectories: true)
                let png = try XCTUnwrap(NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:]))
                try png.write(to: previews.appendingPathComponent("menu-summary-\(name).png"))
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
