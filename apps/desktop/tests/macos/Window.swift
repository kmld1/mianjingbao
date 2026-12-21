// Return the largest visible normal window belonging to the QA child only.
// Never fall back to capturing a screen, another app, or a system dialog.
import AppKit
guard CommandLine.arguments.count == 2, let pid = Int32(CommandLine.arguments[1]),
      let app = NSRunningApplication(processIdentifier: pid),
      app.executableURL?.lastPathComponent == "mianjingbao-desktop" else {exit(2)}
let entries = CGWindowListCopyWindowInfo([.optionOnScreenOnly,.excludeDesktopElements], kCGNullWindowID)
var size = 0.0
var identifier: Int?
for window in entries as? [[String:Any]] ?? [] {
    guard window[kCGWindowOwnerPID as String] as? Int32 == pid,
          window[kCGWindowLayer as String] as? Int == 0,
          let bounds = window[kCGWindowBounds as String] as? [String:Double],
          let width = bounds["Width"], let height = bounds["Height"], width * height > size
    else {continue}
    identifier = window[kCGWindowNumber as String] as? Int
    size = width * height
}
guard let window = identifier else {exit(3)}
print(window)
