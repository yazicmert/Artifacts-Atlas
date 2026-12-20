import XCTest
@testable import ArtifactAtlasCore

final class ArtifactAtlasCoreTests: XCTestCase {
    func testTranslocationOriginalIsOnlyLookedUpForATranslocatedCopy() {
        // A copy that runs where it is has no other place to update
        XCTAssertNil(AppTranslocation.originalBundlePath(for: URL(fileURLWithPath: "/Applications/ArtifactAtlas.app")))
        XCTAssertNil(AppTranslocation.originalBundlePath(for: URL(fileURLWithPath: "/Volumes/Artifact Atlas/ArtifactAtlas.app")))
        // A path that only looks translocated is not one the system knows: no original is given
        XCTAssertNil(AppTranslocation.originalBundlePath(for: URL(fileURLWithPath: "/private/var/folders/xx/T/AppTranslocation/NOT-A-MOUNT/d/ArtifactAtlas.app")))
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
}
