// An opt-in integration test. Target only the verified, unbundled QA child.
import AppKit

guard CommandLine.arguments.count == 3,
      let pid = Int32(CommandLine.arguments[1]),
      let child = NSRunningApplication(processIdentifier: pid),
      let executable = child.executableURL?.resolvingSymlinksInPath(),
      executable.path == CommandLine.arguments[2],
      executable.lastPathComponent == "mianjingbao-desktop",
      child.bundleIdentifier != "com.mianjingbao.desktop" else { exit(2) }

// Ask AppKit for normal termination even when another app has the focus.
guard !child.isTerminated, child.terminate() else { exit(3) }
