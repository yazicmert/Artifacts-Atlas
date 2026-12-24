import Foundation

/// Which of the scanned apps is at work now, as the backend writes it while the user has it on
/// (src/monitoring/live-activity.js): app names, times and counts only.
public struct LiveActivity: Codable, Sendable, Equatable {
    public struct App: Codable, Sendable, Equatable {
        public let name: String
        public let bundleId: String?
        /// When one of its session records was last written
        public let recordAt: String?
        /// Sessions written within the last minute; 0 when they cannot be told apart
        public let sessions: Int
        /// Files written in the app's own folders since `LiveActivity.since`
        public let files: Int
        public let newFiles: Int
        /// There were more than could be counted
        public let atLeast: Bool
    }

    public let version: Int
    public let at: String
    public let since: String
    public let apps: [App]

    public static let fileName = "live.json"

    /// Nil also for one that is not renewed any more: nobody is looking, so nothing is known.
    public static func load(from dataDirectory: URL, now: Date = Date()) -> LiveActivity? {
        guard let data = try? Data(contentsOf: dataDirectory.appendingPathComponent(fileName)) else { return nil }
        return decode(data, now: now)
    }

    public static func decode(_ data: Data, now: Date) -> LiveActivity? {
        guard let live = try? JSONDecoder().decode(LiveActivity.self, from: data), live.version == 1,
              let at = MenuSummary.date(live.at), now.timeIntervalSince(at) < 150 else { return nil }
        return live
    }

    public func app(_ app: MenuSummary.ScannedApp) -> App? {
        apps.first { $0.name == app.name && $0.bundleId == app.bundleId }
    }
}

extension MenuSummaryText {
    /// "Working now · 12 files written", also for ten minutes after; else nil.
    public static func working(_ app: LiveActivity.App?, now: Date) -> String? {
        guard let app, let at = MenuSummary.date(app.recordAt) else { return nil }
        let seconds = now.timeIntervalSince(at)
        guard seconds < 600 else { return nil }
        let state = seconds < 60 ? "Working now" : "At work \(Int(seconds / 60)) min ago"
        return app.files > 0 ? "\(state) \u{00B7} \(written(app)) written" : state
    }

    /// What an opened row says of it.
    static func liveLines(_ live: LiveActivity?, _ app: MenuSummary.ScannedApp, now: Date) -> [Line] {
        guard let live, let own = live.app(app) else { return [] }
        var lines: [Line] = []
        if own.sessions > 1, let at = MenuSummary.date(own.recordAt), now.timeIntervalSince(at) < 60 {
            lines.append(Line(name: "Sessions at work", value: "\(own.sessions)"))
        }
        if own.files > 0, let since = MenuSummary.date(live.since) {
            lines.append(Line(name: "Written since \(time(since, now: now))", value: written(own) + (own.newFiles > 0 ? ", \(count(own.newFiles)) new" : "")))
        }
        return lines
    }

    private static func written(_ app: LiveActivity.App) -> String {
        app.files == 1 ? "1 file" : "\(count(app.files))\(app.atLeast ? "+" : "") files"
    }

    private static func time(_ date: Date, now: Date) -> String {
        if now.timeIntervalSince(date) >= 12 * 3600 { return day(date, template: "MMMd") }
        let formatter = DateFormatter()
        formatter.dateStyle = .none
        formatter.timeStyle = .short
        return formatter.string(from: date)
    }
}
