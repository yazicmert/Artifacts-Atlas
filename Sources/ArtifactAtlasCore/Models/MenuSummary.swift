import Foundation

/// The numbers the backend writes for the menu bar (src/graph/menu-summary.js): app names, dates
/// and sizes only. The Mac app reads the file and nothing else; it never scans or deletes for it.
public struct MenuSummary: Codable, Sendable, Equatable {
    public struct Point: Codable, Sendable, Equatable {
        public let at: String
        public let bytes: Int64
    }

    public struct ScannedApp: Codable, Sendable, Equatable {
        public let name: String
        public let scannedAt: String
        public let bytes: Int64
        public let deltaBytes: Int64?
        public let removableBytes: Int64?
        public let history: [Point]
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
    public let apps: [ScannedApp]
    public let moreApps: Int
    public let quarantine: Quarantine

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

/// The sentences of the menu bar summary, apart from the view so they can be tested.
public enum MenuSummaryText {
    public static func size(_ bytes: Int64) -> String {
        let formatter = ByteCountFormatter()
        // The window counts in units of 1024 too
        formatter.countStyle = .memory
        formatter.allowsNonnumericFormatting = false
        return formatter.string(fromByteCount: max(0, bytes))
    }

    public static func change(_ app: MenuSummary.ScannedApp) -> String? {
        guard let delta = app.deltaBytes else { return nil }
        if abs(delta) < 1024 * 1024 { return "No change since the scan before" }
        return delta > 0 ? "\(size(delta)) more than the scan before" : "\(size(-delta)) less than the scan before"
    }

    public static func nextDeletion(_ quarantine: MenuSummary.Quarantine, now: Date) -> String? {
        guard quarantine.scheduledBytes > 0, let due = MenuSummary.date(quarantine.nextDueAt) else { return nil }
        if due <= now { return "\(size(quarantine.scheduledBytes)) is due: deleted when you open Artifact Atlas" }
        let day = DateFormatter()
        day.locale = Locale(identifier: "en_US")
        day.setLocalizedDateFormatFromTemplate("MMMd")
        return "\(size(quarantine.scheduledBytes)) scheduled for deletion, next on \(day.string(from: due))"
    }

    public static func scanned(_ app: MenuSummary.ScannedApp, now: Date) -> String {
        guard let date = MenuSummary.date(app.scannedAt) else { return "Scanned" }
        if now.timeIntervalSince(date) < 60 { return "Scanned just now" }
        let relative = RelativeDateTimeFormatter()
        relative.locale = Locale(identifier: "en_US")
        return "Scanned \(relative.localizedString(for: date, relativeTo: now))"
    }
}
