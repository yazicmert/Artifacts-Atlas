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

    private static func app(_ name: String, _ history: [Int64], removable: Int64? = nil, bundleId: String? = nil, logo: String? = nil, since: String? = "2026-01-01T10:00:00.000Z", cleanedUp: Bool = false, uncompared: String? = nil, parts: [MenuSummary.Part]? = nil, grew: MenuSummary.Growth? = nil, leftovers: Int64? = nil, week: MenuSummary.Change? = nil) -> MenuSummary.ScannedApp {
        let last = history[history.count - 1]
        return MenuSummary.ScannedApp(
            name: name,
            bundleId: bundleId,
            icon: nil,
            logo: logo,
            scannedAt: "2026-01-10T10:00:00.000Z",
            bytes: last,
            leftoverBytes: leftovers,
            deltaBytes: history.count > 1 ? last - history[0] : nil,
            since: history.count > 1 ? since : nil,
            cleanedUp: cleanedUp,
            week: week,
            uncompared: history.count > 1 ? nil : uncompared,
            removableBytes: removable,
            parts: parts,
            grew: grew,
            history: history.map { MenuSummary.Point(at: "2026-01-10T10:00:00.000Z", bytes: $0) }
        )
    }

    private static func summary(_ apps: [MenuSummary.ScannedApp], more: Int = 0, held: Int64 = 0) -> MenuSummary {
        MenuSummary(
            version: 1,
            updatedAt: "2026-01-10T12:00:00.000Z",
            update: nil,
            apps: apps,
            moreApps: more,
            removable: nil,
            quarantine: MenuSummary.Quarantine(
                heldBytes: held,
                heldCount: held > 0 ? 3 : 0,
                readyBytes: held / 2,
                scheduledBytes: held / 4,
                nextDueAt: held > 0 ? "2026-01-15T12:00:00.000Z" : nil,
                waitingBytes: held / 4,
                nextReadyAt: held > 0 ? "2026-02-02T12:00:00.000Z" : nil
            )
        )
    }

    /// What a check without a window found, and what it left to the window.
    func testMenuSummarySaysWhatIsNewAndWhenItLooksAgain() throws {
        let json = Self.menuSummaryJSON.replacingOccurrences(of: "\"version\":1", with: "\"version\":1,\"check\":{\"everyMinutes\":60,\"at\":\"2026-01-10T11:30:00.000Z\",\"needWindow\":[\"ChatGPT\"]}")
        let summary = try XCTUnwrap(MenuSummary.decode(Data(json.utf8)))
        XCTAssertEqual(MenuSummaryText.needWindow(summary), "Open the window to refresh ChatGPT")
        let check = try XCTUnwrap(summary.check)
        let now = try XCTUnwrap(MenuSummary.date("2026-01-10T12:00:00.000Z"))
        XCTAssertFalse(check.isDue(startedAt: nil, now: now))
        XCTAssertTrue(check.isDue(startedAt: nil, now: now.addingTimeInterval(1800)))
        // One that was started and did not finish is not tried again at once
        XCTAssertFalse(check.isDue(startedAt: now, now: now.addingTimeInterval(1800)))
        XCTAssertFalse(MenuSummary.Check(everyMinutes: 0, at: nil, needWindow: []).isDue(startedAt: nil, now: now))
        // A file written before, and an app without new files
        let old = try XCTUnwrap(MenuSummary.decode(Data(Self.menuSummaryJSON.utf8)))
        XCTAssertNil(old.check)
        XCTAssertNil(MenuSummaryText.needWindow(old))
        XCTAssertNil(MenuSummaryText.newFiles(old.apps[0]))
        var app = Self.app("Cline", [Self.gb, 2 * Self.gb])
        app.changed = MenuSummary.NewFiles(since: "2026-01-08T10:00:00.000Z", newFiles: 340, newBytes: Self.gb)
        XCTAssertEqual(MenuSummaryText.detail(app, now: now), "2 hr ago \u{00B7} 340 new files")
        XCTAssertEqual(MenuSummaryText.leftovers(app), [MenuSummaryText.Line(name: "New since Jan 8", value: "340 files, 1 GB")])
        XCTAssertEqual(MenuSummaryTarget.newFiles(name: "Cline", bundleId: nil).request, ShellRequest("new-files", name: "Cline"))
    }

    private static let liveJSON = "{\"version\":1,\"at\":\"2026-01-10T11:59:30.000Z\",\"since\":\"2026-01-10T11:00:00.000Z\",\"apps\":[{\"name\":\"Cline\",\"bundleId\":null,\"watched\":true,\"recordAt\":\"2026-01-10T11:59:28.000Z\",\"sessions\":2,\"files\":1240,\"newFiles\":3,\"atLeast\":false},{\"name\":\"ChatGPT\",\"bundleId\":null,\"watched\":true,\"recordAt\":null,\"sessions\":0,\"files\":1,\"newFiles\":0,\"atLeast\":false}]}"

    /// Which app is at work, from the file the backend renews.
    func testLiveActivitySaysWhoIsAtWorkAndNothingOnceNobodyLooks() throws {
        let now = try XCTUnwrap(MenuSummary.date("2026-01-10T12:00:00.000Z"))
        let live = try XCTUnwrap(LiveActivity.decode(Data(Self.liveJSON.utf8), now: now))
        let cline = Self.app("Cline", [Self.gb]), chatGPT = Self.app("ChatGPT", [Self.gb])
        XCTAssertEqual(MenuSummaryText.detail(cline, now: now, live: live.app(cline)), "Working now \u{00B7} 1,240 files written")
        XCTAssertEqual(MenuSummaryText.working(live.app(cline), now: now.addingTimeInterval(180)), "At work 3 min ago \u{00B7} 1,240 files written")
        XCTAssertNil(MenuSummaryText.working(live.app(cline), now: now.addingTimeInterval(700)))
        // Files alone do not say that it is at work
        XCTAssertEqual(MenuSummaryText.detail(chatGPT, now: now, live: live.app(chatGPT)), MenuSummaryText.detail(chatGPT, now: now))
        XCTAssertEqual(MenuSummaryText.liveLines(live, cline, now: now).map { $0.value }, ["2", "1,240 files, 3 new"])
        XCTAssertEqual(MenuSummaryText.liveLines(live, chatGPT, now: now).map { $0.value }, ["1 file"])
        XCTAssertNil(live.app(Self.app("Cline", [Self.gb], bundleId: "com.example.other")))
        XCTAssertNil(LiveActivity.decode(Data(Self.liveJSON.utf8), now: now.addingTimeInterval(300)))
        XCTAssertNil(MenuSummary.decode(Data(Self.menuSummaryJSON.utf8))?.live)
    }

    func testMenuSummaryHeadlineClaimsOnlyWhatIsKnown() throws {
        let one = MenuSummaryText.headline(Self.summary([Self.app("Antigravity", [Self.gb], removable: 2 * Self.gb), Self.app("Claude", [Self.gb])]))
        XCTAssertEqual(one, MenuSummaryText.Headline(isAmount: true, title: "2 GB", detail: "In Antigravity \u{00B7} 1 not checked yet"))
        // Two scans may count the same files
        let two = MenuSummaryText.headline(Self.summary([Self.app("A", [Self.gb], removable: Self.gb), Self.app("B", [Self.gb], removable: Self.gb)]))
        XCTAssertEqual(two.title, "Up to 2 GB")
        XCTAssertEqual(two.detail, "In 2 of 2 apps, at their last scans")
        XCTAssertEqual(MenuSummaryText.headline(Self.summary([Self.app("Cline", [Self.gb], removable: 0)])).detail, "At the last scan of Cline")
        let unknown = MenuSummaryText.headline(Self.summary([Self.app("A", [Self.gb]), Self.app("B", [Self.gb])]))
        XCTAssertEqual(unknown.title, "2 apps scanned")
        let partly = MenuSummaryText.headline(Self.summary([Self.app("A", [Self.gb], removable: 0), Self.app("B", [Self.gb])]))
        XCTAssertEqual(partly.detail, "In 1 of 2 apps \u{00B7} 1 not checked yet")
        // The backend's own numbers count, with the apps past the listed ones
        let written = Self.menuSummaryJSON.replacingOccurrences(
            of: "\"moreApps\":0,",
            with: "\"moreApps\":4,\"removable\":{\"bytes\":5368709120,\"apps\":3,\"onlyApp\":null,\"unknownApps\":1},"
        )
        let decoded = try XCTUnwrap(MenuSummary.decode(Data(written.utf8)))
        XCTAssertEqual(MenuSummaryText.headline(decoded).title, "Up to 5 GB")
        XCTAssertEqual(MenuSummaryText.headline(decoded).detail, "In 3 of 6 apps \u{00B7} 1 not checked yet")
    }

    func testMenuSummaryRowsSayWhyAndSinceWhen() throws {
        let now = try XCTUnwrap(MenuSummary.date("2026-01-10T12:00:00.000Z"))
        XCTAssertEqual(MenuSummaryText.removable(Self.app("A", [1])), "not checked yet")
        XCTAssertEqual(MenuSummaryText.removable(Self.app("A", [1], removable: 0)), "nothing suggested")
        XCTAssertEqual(MenuSummaryText.removable(Self.app("A", [1], removable: Self.gb)), "1 GB removable")
        XCTAssertEqual(MenuSummaryText.change(Self.app("A", [1], uncompared: "FIRST_SCAN")), "first scan")
        XCTAssertEqual(MenuSummaryText.change(Self.app("A", [1], uncompared: "DIFFERENT_SCOPE")), "change after next scan")
        XCTAssertNil(MenuSummaryText.change(Self.app("A", [1])), "a file from before does not say")
        let grown = Self.app("A", [Self.gb, 3 * Self.gb])
        XCTAssertEqual(MenuSummaryText.detail(grown, now: now), "2 hr ago \u{00B7} +2 GB in 9 days")
        XCTAssertEqual(MenuSummaryText.change(Self.app("A", [Self.gb, 3 * Self.gb], since: "2026-01-10T06:30:00.000Z")), "+2 GB in 3 hr")
        XCTAssertEqual(MenuSummaryText.change(Self.app("A", [3 * Self.gb, Self.gb], cleanedUp: true)), "\u{2212}2 GB after cleanup")
        XCTAssertTrue(MenuSummaryText.spoken(grown, now: now).contains("2 GB more than 9 days before. Not checked yet"))
        // What waits in the Quarantine, and from when it may be emptied
        let held = Self.summary([grown], held: 4 * Self.gb).quarantine
        XCTAssertEqual(MenuSummaryText.quarantineDetails(held, now: now), ["1 GB scheduled, next Jan 15", "2 GB can be emptied now", "1 GB can be emptied, from Feb 2 on"])
        let later = try XCTUnwrap(MenuSummary.date("2026-02-03T12:00:00.000Z"))
        XCTAssertEqual(MenuSummaryText.quarantineDetails(held, now: later).count, 2, "a date that has passed is not promised")
    }

    func testMenuSummaryRowSaysWhatItConsistsOf() {
        let grew = Self.app("A", [Self.gb], grew: MenuSummary.Growth(id: "temp", bytes: 2 * Self.gb, since: "2025-12-29T10:00:00.000Z"))
        XCTAssertEqual(MenuSummaryText.partLabel("temp", of: grew), "Caches, logs, temp \u{00B7} grew most, +2 GB")
        XCTAssertEqual(MenuSummaryText.partLabel("sessions", of: grew), "Session records")
        XCTAssertNil(MenuSummaryText.partName("something new"))
        // The bar is as wide as it is meant to be, and a small part can still be seen
        let widths = MenuSummaryBar.widths([600, 399, 1], total: 304, gap: 2, least: 3)
        XCTAssertEqual(widths.reduce(0, +), 300, accuracy: 0.001)
        XCTAssertEqual(widths[2], 3)
        XCTAssertGreaterThan(widths[0], widths[1])
        XCTAssertEqual(MenuSummaryBar.widths([], total: 304, gap: 2, least: 3), [])
        XCTAssertEqual(MenuSummaryBar.widths([0], total: 304, gap: 2, least: 3), [])
    }

    func testMenuSummaryRowSaysHowTheLeftoversChanged() throws {
        let now = try XCTUnwrap(MenuSummary.date("2026-01-10T12:00:00.000Z"))
        let week = MenuSummary.Change(deltaBytes: -Self.gb, since: "2026-01-04T10:00:00.000Z", cleanedUp: true)
        let row = Self.app("A", [12 * Self.gb, 15 * Self.gb], leftovers: 14 * Self.gb, week: week)
        XCTAssertEqual(MenuSummaryText.leftovers(row), [
            MenuSummaryText.Line(name: "Without project folders", value: "14 GB"),
            MenuSummaryText.Line(name: "Change in 6 days", value: "\u{2212}1 GB after cleanup"),
            MenuSummaryText.Line(name: "Change in 9 days", value: "+3 GB")
        ])
        XCTAssertTrue(MenuSummaryText.spoken(row, now: now).contains("3 GB more without project folders than 9 days before"))
        // Nothing to compare with yet, and no project folders to leave out
        XCTAssertEqual(MenuSummaryText.leftovers(Self.app("A", [Self.gb], leftovers: Self.gb)), [MenuSummaryText.Line(name: "Change", value: "after next scan")])
        XCTAssertEqual(MenuSummaryText.leftovers(Self.app("A", [Self.gb, 2 * Self.gb])), [], "a file from before does not say what the change is of")
        // What is little is measured by the leftovers, not by a large project
        let small = Self.app("A", [100 * Self.gb, 100 * Self.gb + 50 * Self.mb], leftovers: Self.gb)
        XCTAssertEqual(MenuSummaryText.leftovers(small).last?.value, "+50 MB")
        XCTAssertEqual(MenuSummaryText.change(small), "+50 MB in 9 days")
    }

    func testMenuSummaryLineAndTextNeverDisagree() {
        // What the text calls little change is drawn flat, for a small and for a large app
        let steady: [[Int64]] = [
            [7 * Self.gb, 7 * Self.gb + Self.mb / 2],
            [64 * Self.gb, 64 * Self.gb + 60 * Self.mb],
            [Self.mb, 2 * Self.mb - 1]
        ]
        for history in steady {
            XCTAssertEqual(MenuSummaryText.change(Self.app("A", history)), "little change in 9 days")
            let heights = MenuSummaryLine.heights(history)
            XCTAssertLessThan(abs(heights[1] - heights[0]), 0.04)
        }
        XCTAssertEqual(MenuSummaryText.change(Self.app("A", [3 * Self.gb, 2 * Self.gb])), "\u{2212}1 GB in 9 days")
        XCTAssertEqual(MenuSummaryLine.heights([3 * Self.gb, 2 * Self.gb]), [1, 0])
        XCTAssertEqual(MenuSummaryLine.heights([Self.gb]), [])
    }

    func testARowOfTheSummaryAsksForAScanOfItsApp() throws {
        for (name, bundleId) in [("ChatGPT", "com.openai.codex"), ("Antigravity", "com.google.antigravity"), ("Code", "com.microsoft.VSCode"), ("Cline", nil), ("Claude", "com.anthropic.claudefordesktop")] as [(String, String?)] {
            let request = try XCTUnwrap(MenuSummaryTarget.app(name: name, bundleId: bundleId).request)
            let sent = try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(request)) as? [String: String])
            var expected = ["action": "scan-app", "name": name]
            expected["bundleId"] = bundleId
            XCTAssertEqual(sent, expected)
        }
        XCTAssertNil(MenuSummaryTarget.window.request)
        XCTAssertEqual(MenuSummaryTarget.quarantine.request, ShellRequest("quarantine"))
        XCTAssertEqual(MenuSummaryTarget.update.request, ShellRequest("update"))
    }

    func testWhatIsChosenWithoutAWindowWaitsForThePage() {
        let start = Date(timeIntervalSince1970: 0)
        let scan = ShellRequest("scan-app", name: "ChatGPT")
        var queue = ShellRequestQueue()
        // Nothing runs yet: the page takes it when it is ready, once
        XCTAssertNil(queue.ask(scan, hasWindow: false, now: start))
        queue.pageIsGone()
        XCTAssertEqual(queue.pageIsReady(now: start.addingTimeInterval(20)), scan)
        XCTAssertNil(queue.pageIsReady(now: start.addingTimeInterval(21)))
        // The window is open: at once
        XCTAssertEqual(queue.ask(scan, hasWindow: true, now: start), scan)
        XCTAssertNil(queue.pageIsReady(now: start))
        // Closed and opened again: the new window is there before its page is
        queue.pageIsGone()
        XCTAssertNil(queue.ask(ShellRequest("quarantine"), hasWindow: true, now: start))
        XCTAssertNil(queue.ask(scan, hasWindow: true, now: start))
        XCTAssertEqual(queue.pageIsReady(now: start.addingTimeInterval(5)), scan, "the last choice counts")
        // A window that took too long does nothing unasked
        queue.pageIsGone()
        XCTAssertNil(queue.ask(scan, hasWindow: false, now: start))
        XCTAssertNil(queue.pageIsReady(now: start.addingTimeInterval(120)))
    }

    func testANewerVersionIsMarkedOnlyWhileItIsNewer() throws {
        XCTAssertEqual(AppVersion.newer("0.37.0", than: "0.36.0"), "0.37.0")
        XCTAssertEqual(AppVersion.newer("0.10.0", than: "v0.9.9"), "0.10.0")
        // After the update the file still names the version that is running now
        XCTAssertNil(AppVersion.newer("0.37.0", than: "0.37.0"))
        XCTAssertNil(AppVersion.newer("0.37.0", than: "1.0.0"))
        for text in ["", "0.37", "0.37.0.1", "0.37.0-beta", "0.37.0\n", "newest", "99999999999999999999.0.0"] {
            XCTAssertNil(AppVersion.newer(text, than: "0.36.0"), text)
        }
        XCTAssertNil(AppVersion.newer(nil, than: "0.36.0"))
        XCTAssertNil(AppVersion.newer("0.37.0", than: nil))

        // A file written before the version was kept there has none
        XCTAssertNil(try XCTUnwrap(MenuSummary.decode(Data(Self.menuSummaryJSON.utf8))).update)
        let written = Self.menuSummaryJSON.replacingOccurrences(of: "\"moreApps\":0,", with: "\"moreApps\":0,\"update\":\"0.37.0\",")
        XCTAssertEqual(try XCTUnwrap(MenuSummary.decode(Data(written.utf8))).update, "0.37.0")
        XCTAssertEqual(MenuSummaryText.updateAvailable("0.37.0"), "Version 0.37.0 is available")
    }

    /// The menu bar tints a template by its shape alone, so the dot has to be part of the shape.
    @MainActor func testMenuBarIconHasADotForANewVersion() throws {
        func drawn(marked: Bool, scale: Int) throws -> NSBitmapImageRep {
            let image = MenuBarIcon.image(marked: marked)
            XCTAssertTrue(image.isTemplate)
            let bitmap = try XCTUnwrap(NSBitmapImageRep(
                bitmapDataPlanes: nil, pixelsWide: Int(image.size.width) * scale, pixelsHigh: Int(image.size.height) * scale,
                bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
                colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0
            ))
            bitmap.size = image.size
            NSGraphicsContext.saveGraphicsState()
            defer { NSGraphicsContext.restoreGraphicsState() }
            NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: bitmap)
            image.draw(in: NSRect(origin: .zero, size: image.size))
            return bitmap
        }
        func alpha(_ bitmap: NSBitmapImageRep, _ x: Int, _ y: Int) -> CGFloat {
            bitmap.colorAt(x: x, y: y)?.alphaComponent ?? 0
        }
        for scale in [1, 2] {
            let plain = try drawn(marked: false, scale: scale)
            let marked = try drawn(marked: true, scale: scale)
            XCTAssertGreaterThan(alpha(marked, 17 * scale, 2 * scale), 0.9, "the dot, at the top right")
            XCTAssertLessThan(alpha(marked, 13 * scale, 2 * scale), 0.1, "apart from the mark")
            // The mark itself stays as it is
            for x in stride(from: 0, to: 15 * scale, by: scale) {
                for y in stride(from: 0, to: 16 * scale, by: scale) {
                    XCTAssertEqual(alpha(marked, x, y), alpha(plain, x, y), accuracy: 0.05)
                }
            }
            if let folder = ProcessInfo.processInfo.environment["ATLAS_PREVIEW_DIR"].map({ URL(fileURLWithPath: $0) }) {
                try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
                let png = try XCTUnwrap(marked.representation(using: .png, properties: [:]))
                try png.write(to: folder.appendingPathComponent("menu-bar-icon-update-\(scale)x.png"))
            }
        }
        XCTAssertEqual(MenuBarIcon.label(marked: true), "Artifact Atlas, update available")
        XCTAssertEqual(MenuBarIcon.image(marked: true).accessibilityDescription, "Artifact Atlas, update available")
        XCTAssertEqual(MenuBarIcon.image(marked: false).accessibilityDescription, "Artifact Atlas")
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
            Self.app("Finder", [56 * Self.gb], bundleId: "com.apple.finder", uncompared: "DIFFERENT_SCOPE"),
            Self.app("Cline", [284 * Self.mb], removable: 0, logo: "cline", uncompared: "FIRST_SCAN"),
            Self.app("ChatGPT", [74 * Self.gb, 62 * Self.gb, 50 * Self.gb, 50 * Self.gb + 512 * Self.mb], parts: [
                MenuSummary.Part(id: "sessions", bytes: 21 * Self.gb), MenuSummary.Part(id: "projects", bytes: 15 * Self.gb),
                MenuSummary.Part(id: "temp", bytes: 9 * Self.gb), MenuSummary.Part(id: "models", bytes: 5 * Self.gb),
                MenuSummary.Part(id: "other", bytes: 512 * Self.mb)
            ], grew: MenuSummary.Growth(id: "temp", bytes: 1023 * Self.mb, since: "2025-12-15T10:00:00.000Z"), leftovers: 35 * Self.gb + 512 * Self.mb, week: MenuSummary.Change(deltaBytes: -1023 * Self.mb, since: "2026-01-03T10:00:00.000Z", cleanedUp: true)),
            Self.app("Claude", [72 * Self.gb, 73 * Self.gb, 66 * Self.gb, 64 * Self.gb], cleanedUp: true),
            Self.app("Visual Studio Code Insiders", [2 * Self.gb, 1023 * Self.mb], removable: 953 * Self.mb)
        ]
        var fresh = Self.app("Cline", [2 * Self.gb, 3 * Self.gb], removable: Self.gb, logo: "cline", parts: [MenuSummary.Part(id: "sessions", bytes: 3 * Self.gb)], leftovers: 3 * Self.gb)
        fresh.changed = MenuSummary.NewFiles(since: "2026-01-08T10:00:00.000Z", newFiles: 1340, newBytes: Self.gb)
        var checked = Self.summary([fresh, Self.app("ChatGPT", [Self.gb])])
        checked.check = MenuSummary.Check(everyMinutes: 60, at: nil, needWindow: ["ChatGPT"])
        let states: [(name: String, summary: MenuSummary?, update: String?, opened: String?)] = [
            ("two", MenuSummary.decode(Data(Self.menuSummaryJSON.utf8)), nil, nil),
            ("six", Self.summary(six, more: 3, held: Self.gb), nil, nil),
            ("six-update", Self.summary(six, more: 3, held: Self.gb), "0.37.0", nil),
            ("six-open", Self.summary(six, more: 3, held: Self.gb), "0.37.0", "ChatGPT|"),
            ("six-open-old", Self.summary(six, more: 3, held: Self.gb), nil, "Cline|"),
            ("one", Self.summary([Self.app("Cline", [284 * Self.mb], removable: 0)]), nil, nil),
            ("unknown", Self.summary([Self.app("Cline", [284 * Self.mb])]), nil, nil),
            ("refresh", checked, nil, "Cline|"),
            ("refreshing", checked, nil, nil),
            ("live", checked, nil, "Cline|"),
            ("empty", nil, nil, nil),
            ("empty-update", nil, "0.37.0", nil)
        ]
        let previews = ProcessInfo.processInfo.environment["ATLAS_PREVIEW_DIR"].map { URL(fileURLWithPath: $0) }
        for (name, shown, update, opened) in states {
            for scheme in [ColorScheme.dark, .light] {
                let view = MenuSummaryView(summary: shown, live: name == "live" ? LiveActivity.decode(Data(Self.liveJSON.utf8), now: now) : nil, now: now, update: update, isRefreshing: name == "refresh" ? false : name == "refreshing" ? true : nil, opened: opened, icon: { MenuSummaryPicture.image(for: $0, dataDirectory: FileManager.default.temporaryDirectory) }, onOpen: { _ in }, onQuit: {})
                    .background(scheme == .dark ? Color(white: 0.16) : Color(white: 0.96))
                    .environment(\.colorScheme, scheme)
                let renderer = ImageRenderer(content: view)
                renderer.scale = 2
                let image = try XCTUnwrap(renderer.cgImage)
                XCTAssertEqual(image.width, 784)
                // Fits a 13-inch screen without scrolling, with the most it can show
                XCTAssertLessThan(image.height, 2 * (560 + (update == nil ? 0 : 60) + (opened == nil ? 0 : 170)), name)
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
