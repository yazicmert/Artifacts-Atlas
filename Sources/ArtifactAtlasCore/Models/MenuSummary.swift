import Foundation

/// The numbers the backend writes for the menu bar (src/graph/menu-summary.js): app names, bundle
/// identifiers, dates and sizes only. The Mac app reads the file and nothing else; Refresh has the backend
/// look at the apps again (`SummaryWork`).
public struct MenuSummary: Codable, Sendable, Equatable {
    public struct Point: Codable, Sendable, Equatable {
        public let at: String
        public let bytes: Int64
    }

    /// One part of an app's size: `sessions`, `projects`, `temp`, `models` or `other`.
    public struct Part: Codable, Sendable, Equatable {
        public let id: String
        public let bytes: Int64
    }

    /// The part that grew most since the scan at `since`.
    public struct Growth: Codable, Sendable, Equatable {
        public let id: String
        public let bytes: Int64
        public let since: String
    }

    /// The change since the scan at `since`.
    public struct Change: Codable, Sendable, Equatable {
        public let deltaBytes: Int64
        public let since: String
        /// The fall is mostly what the user moved to the Quarantine
        public let cleanedUp: Bool
    }

    /// Files that are new since the last scan the user started, found by a check without a window.
    public struct NewFiles: Codable, Sendable, Equatable {
        public let since: String
        public let newFiles: Int
        public let newBytes: Int64

        public init(since: String, newFiles: Int, newBytes: Int64) {
            self.since = since
            self.newFiles = newFiles
            self.newBytes = newBytes
        }
    }

    /// The check made while no window is open (src/monitoring/background-check.js).
    public struct Check: Codable, Sendable, Equatable {
        /// 0 when only the user's Refresh starts it
        public let everyMinutes: Int
        public let at: String?
        /// Apps the last one left to the window, because macOS would ask about their folders
        public let needWindow: [String]

        public init(everyMinutes: Int, at: String?, needWindow: [String]) {
            self.everyMinutes = everyMinutes
            self.at = at
            self.needWindow = needWindow
        }

        /// A check that did not finish is tried again after the same time, not at once.
        public func isDue(startedAt: Date?, now: Date) -> Bool {
            guard everyMinutes > 0 else { return false }
            guard let last = [MenuSummary.date(at), startedAt].compactMap({ $0 }).max() else { return true }
            return now.timeIntervalSince(last) >= Double(everyMinutes) * 60
        }
    }

    public struct ScannedApp: Codable, Sendable, Equatable {
        public let name: String
        /// To show the icon of the user's own copy; missing in files written before 0.36
        public let bundleId: String?
        /// A picture the backend copied into `menu-icons`, by file name
        public let icon: String?
        /// A logo the app ships, by name, for an app without a picture
        public let logo: String?
        public let scannedAt: String
        public let bytes: Int64
        /// The size without the user's project folders, which the changes are of; missing when the
        /// scan did not keep its parts and in files before 0.41, where they are of the whole size
        public let leftoverBytes: Int64?
        /// The change over the time since `since`; missing when there is no scan to compare with
        public let deltaBytes: Int64?
        public let since: String?
        /// The fall is mostly what the user moved to the Quarantine
        public let cleanedUp: Bool?
        /// The change since about a week ago, when that is another scan than the one above
        public let week: Change?
        /// Why there is no change to show: `FIRST_SCAN`, or `DIFFERENT_SCOPE` when the earlier
        /// scans counted other things. This and the two above are missing in files before 0.39
        public let uncompared: String?
        /// Missing when it was never worked out, 0 when nothing is suggested
        public let removableBytes: Int64?
        /// What the size consists of; missing for a scan made before 0.39
        public let parts: [Part]?
        public let grew: Growth?
        public let history: [Point]
        /// Missing after a scan in the window, which shows its files itself, and before 0.53
        public var changed: NewFiles? = nil
    }

    /// What all scanned apps have to remove, also those past the listed ones.
    public struct Removable: Codable, Sendable, Equatable {
        public let bytes: Int64
        public let apps: Int
        public let onlyApp: String?
        public let unknownApps: Int
    }

    public struct Quarantine: Codable, Sendable, Equatable {
        public let heldBytes: Int64
        public let heldCount: Int
        public let readyBytes: Int64
        public let scheduledBytes: Int64
        public let nextDueAt: String?
        /// Moved by hand and still waiting, and when the first of these may be emptied; missing before 0.39
        public let waitingBytes: Int64?
        public let nextReadyAt: String?
    }

    public let version: Int
    public let updatedAt: String
    /// The newer version of Artifact Atlas the backend's last check found; compare it with this
    /// copy's own (`AppVersion.newer`) before showing it
    public let update: String?
    public let apps: [ScannedApp]
    public let moreApps: Int
    /// Missing in files written before 0.36
    public let removable: Removable?
    public let quarantine: Quarantine
    /// Missing in files written before 0.53
    public var check: Check? = nil
    /// The user wants to see which app is at work (`LiveActivity`); missing before 0.55
    public var live: Bool? = nil

    /// The same from the listed apps, for a file that does not say it.
    public var removableNow: Removable {
        if let removable { return removable }
        let some = apps.filter { ($0.removableBytes ?? 0) > 0 }
        return Removable(
            bytes: some.reduce(Int64(0)) { $0 + ($1.removableBytes ?? 0) },
            apps: some.count,
            onlyApp: some.count == 1 ? some[0].name : nil,
            unknownApps: apps.filter { $0.removableBytes == nil }.count + moreApps
        )
    }

    public static let fileName = "menu-summary.json"

    /// Nil when nothing was scanned yet, or when the file is not one this version understands.
    public static func load(from dataDirectory: URL) -> MenuSummary? {
        guard let data = try? Data(contentsOf: dataDirectory.appendingPathComponent(fileName)) else { return nil }
        return decode(data)
    }

    public static func decode(_ data: Data) -> MenuSummary? {
        guard let summary = try? JSONDecoder().decode(MenuSummary.self, from: data), summary.version == 1 else { return nil }
        return summary
    }

    /// The backend's dates carry milliseconds, which the plain ISO 8601 parser refuses.
    public static func date(_ text: String?) -> Date? {
        guard let text else { return nil }
        let precise = ISO8601DateFormatter()
        precise.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return precise.date(from: text) ?? ISO8601DateFormatter().date(from: text)
    }
}

/// Versions as the app's releases have them: "1.2.3", with or without a "v".
public enum AppVersion {
    /// `found` when it is newer than the running copy, else nil: a file written before an update
    /// still names the version that is running now. Nil too when either is not a version.
    public static func newer(_ found: String?, than running: String?) -> String? {
        guard let there = parts(found), let here = parts(running), here.lexicographicallyPrecedes(there) else { return nil }
        return there.map { String($0) }.joined(separator: ".")
    }

    private static func parts(_ text: String?) -> [Int]? {
        guard let text, text.range(of: "^v?[0-9]+\\.[0-9]+\\.[0-9]+$", options: .regularExpression) != nil else { return nil }
        let numbers = text.drop(while: { $0 == "v" }).split(separator: ".").compactMap { Int($0) }
        return numbers.count == 3 ? numbers : nil
    }
}

/// The sentences of the menu bar summary, apart from the view so they can be tested.
public enum MenuSummaryText {
    public static func size(_ bytes: Int64) -> String {
        let formatter = ByteCountFormatter()
        // The window counts in units of 1024 too
        formatter.countStyle = .memory
        formatter.allowsNonnumericFormatting = false
        return formatter.string(fromByteCount: max(0, bytes))
    }

    /// Less than a thousandth of the app's size, or a megabyte, is not worth a number.
    static func isLittle(_ delta: Int64, of bytes: Int64) -> Bool {
        abs(delta) < max(1024 * 1024, bytes / 1000)
    }

    /// The change over the time shown, short: "+3 GB in 12 days"; or why there is none to show.
    public static func change(_ app: MenuSummary.ScannedApp) -> String? {
        guard let delta = app.deltaBytes else {
            switch app.uncompared {
            case "FIRST_SCAN": return "first scan"
            case "DIFFERENT_SCOPE": return "change after next scan"
            default: return nil
            }
        }
        let over = period(from: app.since, to: app.scannedAt).map { " in \($0)" } ?? ""
        if isLittle(delta, of: app.leftoverBytes ?? app.bytes) { return "little change\(over)" }
        if delta > 0 { return "+\(size(delta))\(over)" }
        return "\u{2212}\(size(-delta))\(app.cleanedUp == true ? " after cleanup" : over)"
    }

    public struct Line: Equatable, Sendable, Identifiable {
        public let name: String
        public let value: String
        public var id: String { name }
    }

    /// Below what an opened app consists of: its size without project folders, and how that
    /// changed over about a week and a month. Each line names the time between the two scans.
    public static func leftovers(_ app: MenuSummary.ScannedApp) -> [Line] {
        var lines: [Line] = []
        if let new = app.changed, new.newFiles > 0, let since = MenuSummary.date(new.since) {
            let files = new.newFiles == 1 ? "1 file" : "\(count(new.newFiles)) files"
            lines.append(Line(name: "New since \(day(since, template: "MMMd"))", value: "\(files), \(size(new.newBytes))"))
        }
        guard let bytes = app.leftoverBytes else { return lines }
        if bytes < app.bytes { lines.append(Line(name: "Without project folders", value: size(bytes))) }
        let whole = app.deltaBytes.flatMap { delta in
            app.since.map { MenuSummary.Change(deltaBytes: delta, since: $0, cleanedUp: app.cleanedUp == true) }
        }
        for change in [app.week, whole].compactMap({ $0 }) {
            guard let time = period(from: change.since, to: app.scannedAt) else { continue }
            let delta = change.deltaBytes
            let value = isLittle(delta, of: bytes) ? "little"
                : delta > 0 ? "+\(size(delta))" : "\u{2212}\(size(-delta))\(change.cleanedUp ? " after cleanup" : "")"
            lines.append(Line(name: "Change in \(time)", value: value))
        }
        if whole == nil { lines.append(Line(name: "Change", value: "after next scan")) }
        return lines
    }

    /// The time the change is counted over: "12 days".
    static func period(from start: String?, to end: String) -> String? {
        guard let from = MenuSummary.date(start), let to = MenuSummary.date(end), to >= from else { return nil }
        let minutes = Int(to.timeIntervalSince(from) / 60)
        if minutes < 60 { return "\(max(1, minutes)) min" }
        if minutes < 24 * 60 { return "\(minutes / 60) hr" }
        let days = Int((Double(minutes) / (24 * 60)).rounded())
        return days == 1 ? "1 day" : "\(days) days"
    }

    /// What a part is called; nil for one this version does not know.
    public static func partName(_ id: String) -> String? {
        switch id {
        case "sessions": return "Session records"
        case "projects": return "Project folders"
        case "temp": return "Caches, logs, temp"
        case "models": return "AI models"
        case "other": return "Other files"
        default: return nil
        }
    }

    /// Beside the part that grew most, over the time the last change below is of: "Session records, grew most, +2 GB".
    public static func partLabel(_ id: String, of app: MenuSummary.ScannedApp) -> String {
        let name = partName(id) ?? ""
        guard let grew = app.grew, grew.id == id else { return name }
        return "\(name) \u{00B7} grew most, +\(size(grew.bytes))"
    }

    /// Instead of the parts, for a scan that did not keep them.
    public static let noParts = "Scan it again to see what takes the space."

    /// The line under an app's name.
    public static func detail(_ app: MenuSummary.ScannedApp, now: Date, live: LiveActivity.App? = nil) -> String {
        if let working = working(live, now: now) { return working }
        // New files say more than the change in size, which the opened row still has
        return [ago(app, now: now), newFiles(app) ?? change(app)].compactMap { $0 }.joined(separator: " \u{00B7} ")
    }

    /// "340 new files", or nil when a check found none or there was none.
    public static func newFiles(_ app: MenuSummary.ScannedApp) -> String? {
        guard let new = app.changed?.newFiles, new > 0 else { return nil }
        return new == 1 ? "1 new file" : "\(count(new)) new files"
    }

    /// What the last check left to the window, or nil.
    public static func needWindow(_ summary: MenuSummary) -> String? {
        guard let names = summary.check?.needWindow, let first = names.first else { return nil }
        return "Open the window to refresh \(names.count == 1 ? first : "\(names.count) apps")"
    }

    static func count(_ number: Int) -> String {
        NumberFormatter.localizedString(from: NSNumber(value: number), number: .decimal)
    }

    /// The line under an app's size: what it has to remove, or that this is not known.
    public static func removable(_ app: MenuSummary.ScannedApp) -> String {
        guard let bytes = app.removableBytes else { return "not checked yet" }
        return bytes > 0 ? "\(size(bytes)) removable" : "nothing suggested"
    }

    /// When the app was scanned, short: "7 min ago".
    public static func ago(_ app: MenuSummary.ScannedApp, now: Date) -> String {
        guard let date = MenuSummary.date(app.scannedAt) else { return "Scanned" }
        let minutes = Int(now.timeIntervalSince(date) / 60)
        if minutes < 1 { return "just now" }
        if minutes < 60 { return "\(minutes) min ago" }
        if minutes < 24 * 60 { return "\(minutes / 60) hr ago" }
        let days = minutes / (24 * 60)
        if days < 30 { return days == 1 ? "1 day ago" : "\(days) days ago" }
        return day(date, template: days < 300 ? "MMMd" : "yMMMd")
    }

    /// The row read out in full.
    public static func spoken(_ app: MenuSummary.ScannedApp, now: Date, live: LiveActivity.App? = nil) -> String {
        var parts = ["\(app.name), \(size(app.bytes))", working(live, now: now), scanned(app, now: now)].compactMap { $0 }
        if let new = newFiles(app) { parts.append(new.prefix(1).uppercased() + new.dropFirst()) }
        if let delta = app.deltaBytes {
            if isLittle(delta, of: app.leftoverBytes ?? app.bytes) {
                parts.append("Little change" + (period(from: app.since, to: app.scannedAt).map { " in \($0)" } ?? ""))
            } else {
                let before = period(from: app.since, to: app.scannedAt).map { "\($0) before" } ?? "the scan before"
                parts.append("\(size(abs(delta))) \(delta > 0 ? "more" : "less")\(app.leftoverBytes == nil ? "" : " without project folders") than \(before)\(app.cleanedUp == true ? ", after a cleanup" : "")")
            }
        } else if let why = change(app) {
            parts.append(why.prefix(1).uppercased() + why.dropFirst())
        }
        switch app.removableBytes {
        case .none: parts.append("Not checked yet for what can be removed")
        case .some(0): parts.append("Nothing suggested to remove")
        case .some(let bytes): parts.append("\(size(bytes)) can be removed, after you review it")
        }
        return parts.joined(separator: ". ")
    }

    public struct Headline: Equatable, Sendable {
        /// Something can be removed: the title is an amount
        public let isAmount: Bool
        public let title: String
        public let detail: String
    }

    /// The answer at the top: what can be removed. The apps' sizes are never added up, since two
    /// scans may count the same files; for the same reason several amounts are "up to" their sum.
    public static func headline(_ summary: MenuSummary) -> Headline {
        let removable = summary.removableNow
        let count = summary.apps.count + summary.moreApps
        let unknown = " \u{00B7} \(removable.unknownApps) not checked yet"
        if removable.bytes > 0 {
            let one = removable.apps == 1
            let place = one ? "In \(removable.onlyApp ?? "1 app")" : "In \(removable.apps) of \(count) apps"
            return Headline(
                isAmount: true,
                title: (one ? "" : "Up to ") + size(removable.bytes),
                detail: place + (removable.unknownApps > 0 ? unknown : one ? ", at its last scan" : ", at their last scans")
            )
        }
        if removable.unknownApps == 0 {
            return Headline(
                isAmount: false,
                title: "Nothing suggested to remove",
                detail: count == 1 ? "At the last scan of \(summary.apps.first?.name ?? "1 app")" : "At the last scans of \(count) apps"
            )
        }
        if removable.unknownApps >= count {
            return Headline(
                isAmount: false,
                title: count == 1 ? "1 app scanned" : "\(count) apps scanned",
                detail: "Scan again to see what can be removed"
            )
        }
        return Headline(
            isAmount: false,
            title: "Nothing suggested to remove",
            detail: "In \(count - removable.unknownApps) of \(count) apps\(unknown)"
        )
    }

    public static func nextDeletion(_ quarantine: MenuSummary.Quarantine, now: Date) -> String? {
        guard quarantine.scheduledBytes > 0, let due = MenuSummary.date(quarantine.nextDueAt) else { return nil }
        if due <= now { return "\(size(quarantine.scheduledBytes)) due when you open Artifact Atlas" }
        return "\(size(quarantine.scheduledBytes)) scheduled, next \(day(due, template: "MMMd"))"
    }

    /// The lines under "Quarantine".
    public static func quarantineDetails(_ quarantine: MenuSummary.Quarantine, now: Date) -> [String] {
        var lines: [String] = []
        if let next = nextDeletion(quarantine, now: now) { lines.append(next) }
        if quarantine.readyBytes > 0 { lines.append("\(size(quarantine.readyBytes)) can be emptied now") }
        if let waiting = quarantine.waitingBytes, waiting > 0, let from = MenuSummary.date(quarantine.nextReadyAt), from > now {
            lines.append("\(size(waiting)) can be emptied, from \(day(from, template: "MMMd")) on")
        }
        if lines.isEmpty { lines.append("Files can be put back") }
        return lines
    }

    /// The row for a newer version of Artifact Atlas.
    public static func updateAvailable(_ version: String) -> String {
        "Version \(version) is available"
    }

    static func day(_ date: Date, template: String) -> String {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US")
        formatter.setLocalizedDateFormatFromTemplate(template)
        return formatter.string(from: date)
    }

    public static func scanned(_ app: MenuSummary.ScannedApp, now: Date) -> String {
        guard let date = MenuSummary.date(app.scannedAt) else { return "Scanned" }
        if now.timeIntervalSince(date) < 60 { return "Scanned just now" }
        let relative = RelativeDateTimeFormatter()
        relative.locale = Locale(identifier: "en_US")
        return "Scanned \(relative.localizedString(for: date, relativeTo: now))"
    }
}

/// Where the points of an app's line go, from 0 (bottom) to 1 (top). The scale never goes below
/// a tenth of the app's size, or 32 MB, so what the text calls little change is drawn flat.
public enum MenuSummaryLine {
    public static func heights(_ values: [Int64]) -> [Double] {
        guard values.count > 1, let low = values.min(), let high = values.max() else { return [] }
        let span = max(Double(high - low), Double(high) * 0.1, 32 * 1024 * 1024)
        let middle = (Double(low) + Double(high)) / 2
        return values.map { 0.5 + (Double($0) - middle) / span }
    }
}

/// The bar of an opened row: how wide each part is. A small part stays visible; the largest gives
/// up what that takes.
public enum MenuSummaryBar {
    public static func widths(_ values: [Int64], total: Double, gap: Double, least: Double) -> [Double] {
        let sum = values.reduce(0) { $0 + Double($1) }
        guard sum > 0, let largest = values.indices.max(by: { values[$0] < values[$1] }) else { return [] }
        let room = total - gap * Double(values.count - 1)
        var widths = values.map { max(least, room * Double($0) / sum) }
        widths[largest] -= widths.reduce(0, +) - room
        return widths
    }
}
