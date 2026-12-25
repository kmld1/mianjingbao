import AppKit
import ObjectiveC

// The standard Quit menu, Dock and system deliver terminate: to NSApplication.
// Tao 0.37 observes applicationWillTerminate, which is too late to cancel.
// Supply only the missing optional selector on Tao's own delegate. Do not
// replace its delegate, its existing methods, or methods on AppKit classes.
@MainActor
@_cdecl("mjb_install_quit_guard")
func installQuitGuard(_ shouldQuit: @escaping @convention(c) () -> Bool) -> Bool {
    let selector = #selector(NSApplicationDelegate.applicationShouldTerminate(_:))
    guard let delegate = NSApp.delegate, let cls = object_getClass(delegate),
          NSStringFromClass(cls).hasPrefix("TaoAppDelegate"),
          !delegate.responds(to: selector),
          let types = protocol_getMethodDescription(
              NSApplicationDelegate.self, selector, false, true
          ).types else { return false }
    let handler: @convention(block) (AnyObject, NSApplication) -> UInt = { _, _ in
        // Cancel the OS request while the WebView asynchronously persists edits.
        // Only a matching, approved request can initiate the final app exit.
        let reply: NSApplication.TerminateReply = shouldQuit() ? .terminateNow : .terminateCancel
        return reply.rawValue
    }
    let implementation = imp_implementationWithBlock(handler)
    guard class_addMethod(cls, selector, implementation, types) else {
        imp_removeBlock(implementation)
        return false
    }
    return delegate.responds(to: selector)
}
