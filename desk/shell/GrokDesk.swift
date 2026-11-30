// Grok Desk — the native window around the desk server.
//
// A plain AppKit app: one NSWindow with a transparent title bar (traffic lights
// float over the page), one WKWebView pointed at http://127.0.0.1:<port>/.
// Nothing else — all logic lives in the Bun server and the page. The window
// refuses to navigate anywhere but loopback; http(s) links go to the browser.
//
//   GrokDesk <url> [--shot <png>]
import Cocoa
import WebKit

let stripHeight: CGFloat = 52

/// Transparent strip over the top of the page: drags the window, zooms on double click.
final class DragStrip: NSView {
    override var mouseDownCanMoveWindow: Bool { true }
    override func mouseDown(with event: NSEvent) {
        if event.clickCount == 2 { window?.zoom(nil) } else { window?.performDrag(with: event) }
    }
}

final class Delegate: NSObject, NSApplicationDelegate, WKNavigationDelegate, WKUIDelegate, NSWindowDelegate {
    let url: URL
    var window: NSWindow!
    var web: WKWebView!

    init(url: URL) { self.url = url }

    func applicationDidFinishLaunching(_ note: Notification) {
        NSApp.setActivationPolicy(.regular)
        NSApp.appearance = NSAppearance(named: .darkAqua)
        buildMenu()

        let ground = NSColor(srgbRed: 0.075, green: 0.067, blue: 0.055, alpha: 1)
        let cfg = WKWebViewConfiguration()
        cfg.preferences.setValue(true, forKey: "developerExtrasEnabled")
        web = WKWebView(frame: .zero, configuration: cfg)
        web.navigationDelegate = self
        web.uiDelegate = self
        web.setValue(false, forKey: "drawsBackground")
        web.underPageBackgroundColor = ground
        if #available(macOS 13.3, *) { web.isInspectable = true }

        window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 1200, height: 800),
            styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
            backing: .buffered, defer: false)
        window.title = "Grok Desk"
        window.titleVisibility = .hidden
        window.titlebarAppearsTransparent = true
        window.isMovableByWindowBackground = false
        window.backgroundColor = ground
        window.minSize = NSSize(width: 760, height: 520)
        window.delegate = self
        window.setFrameAutosaveName("GrokDeskMain")
        if !window.setFrameUsingName("GrokDeskMain") { window.center() }

        let content = NSView(frame: window.contentView!.bounds)
        content.autoresizingMask = [.width, .height]
        web.frame = content.bounds
        web.autoresizingMask = [.width, .height]
        content.addSubview(web)
        let strip = DragStrip(frame: NSRect(x: 0, y: content.bounds.height - stripHeight, width: content.bounds.width, height: stripHeight))
        strip.autoresizingMask = [.width, .minYMargin]
        content.addSubview(strip)
        window.contentView = content

        web.load(URLRequest(url: url))
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ app: NSApplication) -> Bool { true }

    // loopback only; everything else opens in the default browser
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let target = action.request.url else { return decisionHandler(.cancel) }
        if target.host == url.host && target.port == url.port { return decisionHandler(.allow) }
        if target.scheme == "http" || target.scheme == "https" { NSWorkspace.shared.open(target) }
        decisionHandler(.cancel)
    }

    func webView(_ webView: WKWebView, createWebViewWith config: WKWebViewConfiguration,
                 for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let target = action.request.url, target.scheme == "http" || target.scheme == "https" {
            NSWorkspace.shared.open(target)
        }
        return nil
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation nav: WKNavigation!, withError error: Error) {
        // the desk server may still be starting: retry shortly
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) { [url] in webView.load(URLRequest(url: url)) }
    }

    @objc func reload(_ sender: Any?) { web.reload() }

    private func buildMenu() {
        let main = NSMenu()
        func item(_ title: String, _ action: Selector?, _ key: String = "", mods: NSEvent.ModifierFlags = .command) -> NSMenuItem {
            let i = NSMenuItem(title: title, action: action, keyEquivalent: key)
            i.keyEquivalentModifierMask = mods
            return i
        }
        let app = NSMenuItem(); main.addItem(app)
        let appMenu = NSMenu(); app.submenu = appMenu
        appMenu.addItem(item("About Grok Desk", #selector(NSApplication.orderFrontStandardAboutPanel(_:))))
        appMenu.addItem(.separator())
        appMenu.addItem(item("Hide Grok Desk", #selector(NSApplication.hide(_:)), "h"))
        appMenu.addItem(item("Hide Others", #selector(NSApplication.hideOtherApplications(_:)), "h", mods: [.command, .option]))
        appMenu.addItem(.separator())
        appMenu.addItem(item("Quit Grok Desk", #selector(NSApplication.terminate(_:)), "q"))

        let edit = NSMenuItem(); main.addItem(edit)
        let editMenu = NSMenu(title: "Edit"); edit.submenu = editMenu
        editMenu.addItem(item("Undo", Selector(("undo:")), "z"))
        editMenu.addItem(item("Redo", Selector(("redo:")), "z", mods: [.command, .shift]))
        editMenu.addItem(.separator())
        editMenu.addItem(item("Cut", #selector(NSText.cut(_:)), "x"))
        editMenu.addItem(item("Copy", #selector(NSText.copy(_:)), "c"))
        editMenu.addItem(item("Paste", #selector(NSText.paste(_:)), "v"))
        editMenu.addItem(item("Select All", #selector(NSText.selectAll(_:)), "a"))

        let view = NSMenuItem(); main.addItem(view)
        let viewMenu = NSMenu(title: "View"); view.submenu = viewMenu
        let r = item("Reload", #selector(reload(_:)), "r"); r.target = self
        viewMenu.addItem(r)

        let win = NSMenuItem(); main.addItem(win)
        let winMenu = NSMenu(title: "Window"); win.submenu = winMenu
        winMenu.addItem(item("Minimize", #selector(NSWindow.miniaturize(_:)), "m"))
        winMenu.addItem(item("Zoom", #selector(NSWindow.zoom(_:))))
        winMenu.addItem(item("Close", #selector(NSWindow.performClose(_:)), "w"))
        NSApp.mainMenu = main
        NSApp.windowsMenu = winMenu
    }
}

let args = CommandLine.arguments
guard args.count >= 2, let url = URL(string: args[1]), url.host == "127.0.0.1" || url.host == "localhost" else {
    FileHandle.standardError.write(Data("usage: GrokDesk http://127.0.0.1:<port>/\n".utf8))
    exit(64)
}
let app = NSApplication.shared
let delegate = Delegate(url: url)
app.delegate = delegate
app.run()
