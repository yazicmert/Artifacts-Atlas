#if os(macOS)
import AppKit

/// The app's mark for the menu bar: one color, so macOS tints it for a light, dark or tinted bar.
/// While a newer version is known it has a dot beside it. The dot is part of the same one-color
/// shape, so it is as visible as the mark on any bar, and it stands apart from the mark's own
/// three discs so it does not read as one more of them.
public enum MenuBarIcon {
    public static func image(marked: Bool) -> NSImage {
        marked ? withDot : plain
    }

    public static func label(marked: Bool) -> String {
        marked ? "Artifact Atlas, update available" : "Artifact Atlas"
    }

    private static let plain = draw(marked: false)
    private static let withDot = draw(marked: true)

    private static func draw(marked: Bool) -> NSImage {
        // The favicon's geometry (site/favicon.svg), cropped to the mark: 45.5 x 45.5 units
        let side: CGFloat = 16
        let unit = side / 45.5
        let size = NSSize(width: marked ? side + 4 : side, height: side)
        let image = NSImage(size: size, flipped: true) { _ in
            func point(_ x: CGFloat, _ y: CGFloat) -> NSPoint {
                NSPoint(x: (x - 10) * unit, y: (y - 9) * unit)
            }
            func disc(_ center: NSPoint, _ radius: CGFloat) -> NSBezierPath {
                let r = radius * unit
                return NSBezierPath(ovalIn: NSRect(x: center.x - r, y: center.y - r, width: r * 2, height: r * 2))
            }
            let hub = point(20.5, 42.5)
            let recorded = point(33.5, 19)
            let likely = point(46.5, 38.5)
            NSColor.black.set()
            for end in [recorded, likely] {
                let link = NSBezierPath()
                link.move(to: hub)
                link.line(to: end)
                link.lineWidth = 5 * unit
                link.stroke()
            }
            disc(hub, 8.75).fill()
            disc(recorded, 7.25).fill()
            disc(likely, 7).fill()
            if marked {
                // On whole points, so it is sharp on a display of any scale
                NSBezierPath(ovalIn: NSRect(x: side - 1, y: 0, width: 5, height: 5)).fill()
            }
            // The hollow node: a file whose link is only likely
            NSGraphicsContext.current?.compositingOperation = .destinationOut
            disc(likely, 3).fill()
            return true
        }
        image.isTemplate = true
        image.accessibilityDescription = label(marked: marked)
        return image
    }
}
#endif
