#if os(macOS)
import SwiftUI

/// What the menu bar item opens: the last scans, what can go, and what the Quarantine holds.
/// Sizes and app names only; the menu bar is seen by whoever sees the screen.
public struct MenuSummaryView: View {
    private let summary: MenuSummary?
    private let now: Date
    private let onOpen: () -> Void
    private let onQuit: () -> Void

    public init(summary: MenuSummary?, now: Date = Date(), onOpen: @escaping () -> Void, onQuit: @escaping () -> Void) {
        self.summary = summary
        self.now = now
        self.onOpen = onOpen
        self.onQuit = onQuit
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            if let summary, !summary.apps.isEmpty {
                ForEach(Array(summary.apps.enumerated()), id: \.offset) { index, app in
                    if index > 0 { Divider() }
                    appRow(app)
                }
                if summary.moreApps > 0 {
                    Text(summary.moreApps == 1 ? "1 more app in Artifact Atlas" : "\(summary.moreApps) more apps in Artifact Atlas")
                        .font(.system(size: 11))
                        .foregroundStyle(.secondary)
                        .padding(.horizontal, 14)
                        .padding(.bottom, 10)
                }
                if summary.quarantine.heldBytes > 0 {
                    Divider()
                    quarantineRow(summary.quarantine)
                }
            } else {
                Text("No scan yet. Open Artifact Atlas and scan an app to see it here.")
                    .font(.system(size: 12))
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(14)
            }
            Divider()
            HStack {
                actionButton("Open Artifact Atlas", action: onOpen)
                Spacer()
                actionButton("Quit", action: onQuit)
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 10)
        }
        .frame(width: 320)
    }

    private func appRow(_ app: MenuSummary.ScannedApp) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            HStack(alignment: .center, spacing: 10) {
                VStack(alignment: .leading, spacing: 1) {
                    Text(app.name)
                        .font(.system(size: 12, weight: .medium))
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                    Text(MenuSummaryText.size(app.bytes))
                        .font(.system(size: 20, weight: .semibold))
                        .monospacedDigit()
                }
                Spacer()
                if app.history.count > 1 {
                    Sparkline(values: app.history.map { Double($0.bytes) })
                        .frame(width: 96, height: 28)
                        .accessibilityHidden(true)
                }
            }
            if let change = MenuSummaryText.change(app) {
                detail(change)
            }
            if let removable = app.removableBytes, removable > 0 {
                Text("\(MenuSummaryText.size(removable)) can be removed")
                    .font(.system(size: 11, weight: .medium))
            }
            detail(MenuSummaryText.scanned(app, now: now))
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 10)
    }

    private func quarantineRow(_ quarantine: MenuSummary.Quarantine) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            HStack {
                Text("Quarantine")
                    .font(.system(size: 12, weight: .medium))
                    .foregroundStyle(.secondary)
                Spacer()
                Text(MenuSummaryText.size(quarantine.heldBytes))
                    .font(.system(size: 12, weight: .semibold))
                    .monospacedDigit()
            }
            if let next = MenuSummaryText.nextDeletion(quarantine, now: now) {
                detail(next)
            }
            if quarantine.readyBytes > 0 {
                detail("\(MenuSummaryText.size(quarantine.readyBytes)) can be emptied now")
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 10)
    }

    private func detail(_ text: String) -> some View {
        Text(text)
            .font(.system(size: 11))
            .foregroundStyle(.secondary)
            .fixedSize(horizontal: false, vertical: true)
    }

    private func actionButton(_ title: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(title)
                .font(.system(size: 12, weight: .medium))
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }
}

/// The sizes of the last scans, oldest first, with the newest marked.
struct Sparkline: View {
    let values: [Double]

    var body: some View {
        GeometryReader { geometry in
            let points = positions(in: geometry.size)
            ZStack {
                Path { path in
                    guard let first = points.first else { return }
                    path.move(to: first)
                    for point in points.dropFirst() {
                        path.addLine(to: point)
                    }
                }
                .stroke(Color.secondary, style: StrokeStyle(lineWidth: 1.5, lineCap: .round, lineJoin: .round))
                if let last = points.last {
                    Circle()
                        .fill(Color.primary)
                        .frame(width: 5, height: 5)
                        .position(last)
                }
            }
        }
    }

    private func positions(in size: CGSize) -> [CGPoint] {
        guard values.count > 1, let low = values.min(), let high = values.max() else { return [] }
        let inset: CGFloat = 3
        let width = size.width - inset * 2
        let height = size.height - inset * 2
        return values.enumerated().map { index, value in
            let x = inset + width * CGFloat(index) / CGFloat(values.count - 1)
            // A line that never changed runs through the middle
            let share = high > low ? CGFloat((value - low) / (high - low)) : 0.5
            return CGPoint(x: x, y: inset + height * (1 - share))
        }
    }
}
#endif
