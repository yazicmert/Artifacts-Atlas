import Foundation

/// The numbers the backend writes for the menu bar (src/graph/menu-summary.js): app names, bundle
/// identifiers, dates and sizes only. The Mac app reads the file and nothing else; it never scans or deletes for it.
public struct MenuSummary: Codable, Sendable, Equatable {
    public struct Point: Codable, Sendable, Equatable {
        public let at: String
        public let bytes: Int64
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
        public let deltaBytes: Int64?
        public let removableBytes: Int64?
        public let history: [Point]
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

    /// The change since the scan before, short: "+3 GB". Nil when there is no scan to compare with.
    public static func change(_ app: MenuSummary.ScannedApp) -> String? {
        guard let delta = app.deltaBytes else { return nil }
        if isLittle(delta, of: app.bytes) { return "little change" }
        return delta > 0 ? "+\(size(delta))" : "\u{2212}\(size(-delta))"
    }

    /// The line under an app's name.
    public static func detail(_ app: MenuSummary.ScannedApp, now: Date) -> String {
        [ago(app, now: now), change(app)].compactMap { $0 }.joined(separator: " \u{00B7} ")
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
    public static func spoken(_ app: MenuSummary.ScannedApp, now: Date) -> String {
        var parts = ["\(app.name), \(size(app.bytes))", scanned(app, now: now)]
        if let delta = app.deltaBytes {
            if isLittle(delta, of: app.bytes) {
                parts.append("Little change since the scan before")
            } else {
                parts.append("\(size(abs(delta))) \(delta > 0 ? "more" : "less") than the scan before")
            }
        }
        if let removable = app.removableBytes, removable > 0 {
            parts.append("\(size(removable)) can be removed")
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
        if removable.bytes > 0 {
            if removable.apps == 1 {
                return Headline(isAmount: true, title: size(removable.bytes), detail: "From \(removable.onlyApp ?? "1 app"), at its last scan")
            }
            return Headline(isAmount: true, title: "Up to \(size(removable.bytes))", detail: "From \(removable.apps) apps, at their last scans")
        }
        if removable.unknownApps == 0 {
            return Headline(
                isAmount: false,
                title: "Nothing to remove",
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
            title: "Nothing to remove",
            detail: "In \(count - removable.unknownApps) of \(count) apps; scan the others again to see"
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
        if lines.isEmpty { lines.append("Files can be put back") }
        return lines
    }

    /// The row for a newer version of Artifact Atlas.
    public static func updateAvailable(_ version: String) -> String {
        "Version \(version) is available"
    }

    private static func day(_ date: Date, template: String) -> String {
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
